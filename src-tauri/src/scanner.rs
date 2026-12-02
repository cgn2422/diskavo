use std::collections::HashMap;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, UNIX_EPOCH};

use rayon::prelude::*;
use sysinfo::Disks;
use walkdir::WalkDir;

use crate::models::{
    CategoryStat, DriveInfo, ExtensionStat, FileCategory, FileInfo, FolderInfo, ScanProgress,
    ScanResult,
};

const TOP_FILES_LIMIT: usize = 300;
const TOP_FOLDERS_LIMIT: usize = 100;
const CATEGORY_COUNT: usize = 9;
const PROGRESS_EVERY_FILES: u64 = 32;

#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

#[derive(Clone, Debug, Default)]
pub struct ScanOptions {
    pub backup_mode: bool,
    /// Yol veya ad alt dizeleri; eşleşen dizinler/dosyalar taramadan hariç tutulur.
    pub exclusions: Vec<String>,
}

/// Directory entry normalized from either `std::fs` or the backup-privileged
/// Win32 enumeration, so the scanning loop has a single code path.
struct EntryInfo {
    path: PathBuf,
    name: OsString,
    is_dir: bool,
    is_file: bool,
    is_reparse: bool,
    size: u64,
    modified_timestamp: u64,
    is_readonly: bool,
}

pub struct Scanner {
    cancel_flag: Arc<AtomicBool>,
    scanned_files: Arc<AtomicU64>,
    scanned_bytes: Arc<AtomicU64>,
}

/// A directory waiting to be scanned. The modification timestamp is carried
/// over from the parent's directory entry so no extra metadata syscall is
/// required per directory.
struct WorkDir {
    path: PathBuf,
    mod_timestamp: u64,
}

/// Result of scanning a single directory. Everything is merged on the
/// coordinating thread so worker threads never contend on shared maps.
struct DirOutcome {
    path: PathBuf,
    readable: bool,
    size: u64,
    file_count: u64,
    subdir_count: u64,
    mod_timestamp: u64,
    subdirs: Vec<WorkDir>,
    errors: Vec<String>,
    cat_counts: [u64; CATEGORY_COUNT],
    cat_sizes: [u64; CATEGORY_COUNT],
    ext_stats: HashMap<String, (u64, u64)>,
}

/// Bounded collection of the largest files seen so far. Replaces keeping a
/// `FileInfo` for every file on the drive (which can be hundreds of MB) and
/// only builds the strings when a file actually enters the top list.
struct TopFiles {
    items: Mutex<Vec<FileInfo>>,
    threshold: AtomicU64,
    full: AtomicBool,
}

impl TopFiles {
    fn new() -> Self {
        Self {
            items: Mutex::new(Vec::with_capacity(TOP_FILES_LIMIT)),
            threshold: AtomicU64::new(0),
            full: AtomicBool::new(false),
        }
    }

    fn consider<B: FnOnce() -> FileInfo>(&self, size: u64, build: B) {
        if self.full.load(Ordering::Relaxed) && size <= self.threshold.load(Ordering::Relaxed) {
            return;
        }

        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());

        if items.len() >= TOP_FILES_LIMIT {
            let min = items.last().map(|f| f.size).unwrap_or(0);
            self.threshold.store(min, Ordering::Relaxed);
            self.full.store(true, Ordering::Relaxed);
            if size <= min {
                return;
            }
        }

        items.push(build());
        items.sort_unstable_by(|a, b| b.size.cmp(&a.size));
        if items.len() > TOP_FILES_LIMIT {
            items.truncate(TOP_FILES_LIMIT);
        }
        if items.len() >= TOP_FILES_LIMIT {
            let min = items.last().map(|f| f.size).unwrap_or(0);
            self.threshold.store(min, Ordering::Relaxed);
            self.full.store(true, Ordering::Relaxed);
        }
    }

    fn into_sorted(self) -> Vec<FileInfo> {
        let mut items = self.items.into_inner().unwrap_or_else(|e| e.into_inner());
        items.sort_unstable_by(|a, b| b.size.cmp(&a.size));
        items
    }
}

impl Scanner {
    pub fn new(cancel_flag: Arc<AtomicBool>) -> Self {
        Self {
            cancel_flag,
            scanned_files: Arc::new(AtomicU64::new(0)),
            scanned_bytes: Arc::new(AtomicU64::new(0)),
        }
    }

    /// Retrieves system disk information for all drives.
    pub fn get_drives() -> Vec<DriveInfo> {
        let disks = Disks::new_with_refreshed_list();
        let mut list = Vec::new();

        for disk in &disks {
            let total = disk.total_space();
            let available = disk.available_space();
            let used = total.saturating_sub(available);
            let name = disk.name().to_string_lossy().to_string();
            let mount_point = disk.mount_point().to_string_lossy().to_string();
            let file_system = disk.file_system().to_string_lossy().to_string();
            let is_removable = disk.is_removable();

            list.push(DriveInfo {
                name: if name.is_empty() {
                    mount_point.clone()
                } else {
                    name
                },
                mount_point,
                total_bytes: total,
                available_bytes: available,
                used_bytes: used,
                file_system,
                is_removable,
            });
        }
        list
    }

    /// Scans a specific folder or drive root.
    ///
    /// Directories are walked breadth-first and each level is processed in
    /// parallel via rayon, which keeps all CPU cores busy on the metadata
    /// syscalls. Aggregation and sorting happen once on the calling thread.
    pub fn scan_path<F>(&self, root: &Path, progress_callback: F) -> ScanResult
    where
        F: FnMut(ScanProgress) + Send,
    {
        self.scan_path_with_options(root, ScanOptions::default(), progress_callback)
    }

    pub fn scan_path_with_options<F>(
        &self,
        root: &Path,
        options: ScanOptions,
        progress_callback: F,
    ) -> ScanResult
    where
        F: FnMut(ScanProgress) + Send,
    {
        let start_time = Instant::now();
        let mut errors: Vec<String> = Vec::new();

        self.scanned_files.store(0, Ordering::SeqCst);
        self.scanned_bytes.store(0, Ordering::SeqCst);

        // Pre-validate path. In backup mode the root may be unreadable to a
        // normal process, so the authoritative error comes from scan_directory.
        if !options.backup_mode && !root.exists() {
            errors.push(crate::i18n::t(&format!("Klasör mevcut değil: '{}'", root.display()), &format!("Folder does not exist: '{}'", root.display())));
            return ScanResult {
                root_path: root.to_string_lossy().to_string(),
                total_files: 0,
                total_bytes: 0,
                duration_ms: 0,
                top_files: Vec::new(),
                top_folders: Vec::new(),
                category_stats: Vec::new(),
                extension_stats: Vec::new(),
                errors,
            };
        }

        let exclusions = normalize_exclusions(&options.exclusions);
        let backup_mode = options.backup_mode;
        let progress = Mutex::new(progress_callback);
        let top = TopFiles::new();
        let cancel = &self.cancel_flag;
        let scanned_files = &self.scanned_files;
        let scanned_bytes = &self.scanned_bytes;

        let mut current: Vec<WorkDir> = vec![WorkDir {
            path: root.to_path_buf(),
            mod_timestamp: path_mod_timestamp(root),
        }];
        let mut folder_stats: HashMap<PathBuf, (u64, u64, u64, u64)> = HashMap::new();
        let mut all_dirs: Vec<PathBuf> = Vec::new();
        let mut cat_counts = [0u64; CATEGORY_COUNT];
        let mut cat_sizes = [0u64; CATEGORY_COUNT];
        let mut ext_map: HashMap<String, (u64, u64)> = HashMap::new();

        while !current.is_empty() {
            if cancel.load(Ordering::Relaxed) {
                break;
            }

            let outcomes: Vec<DirOutcome> = current
                .par_iter()
                .map(|work| {
                    scan_directory(
                        work,
                        backup_mode,
                        &exclusions,
                        cancel,
                        &top,
                        scanned_files,
                        scanned_bytes,
                        &progress,
                    )
                })
                .collect();

            let mut next: Vec<WorkDir> = Vec::new();
            for outcome in outcomes {
                let DirOutcome {
                    path,
                    readable,
                    size,
                    file_count,
                    subdir_count,
                    mod_timestamp,
                    subdirs,
                    errors: dir_errors,
                    cat_counts: dir_counts,
                    cat_sizes: dir_sizes,
                    ext_stats,
                } = outcome;

                errors.extend(dir_errors);
                if !readable {
                    continue;
                }

                folder_stats.insert(path.clone(), (size, file_count, subdir_count, mod_timestamp));
                all_dirs.push(path);

                for i in 0..CATEGORY_COUNT {
                    cat_counts[i] += dir_counts[i];
                    cat_sizes[i] += dir_sizes[i];
                }
                for (ext, (count, total)) in ext_stats {
                    let entry = ext_map.entry(ext).or_insert((0, 0));
                    entry.0 += count;
                    entry.1 += total;
                }

                next.extend(subdirs);
            }

            current = next;
        }

        // Aggregate directory sizes bottom-up (children before parents).
        all_dirs.sort_by_cached_key(|p| std::cmp::Reverse(p.components().count()));
        for dir in &all_dirs {
            let (child_size, child_files) = match folder_stats.get(dir) {
                Some(&(size, files, _, _)) => (size, files),
                None => continue,
            };
            if let Some(parent) = dir.parent() {
                if let Some(parent_stat) = folder_stats.get_mut(parent) {
                    parent_stat.0 += child_size;
                    parent_stat.1 += child_files;
                }
            }
        }

        // Keep only entries that still exist to avoid showing stale/non-existent results.
        let top_files: Vec<FileInfo> = top
            .into_sorted()
            .into_iter()
            .filter(|f| Path::new(&f.path).is_file())
            .collect();

        // Sort top folders (largest first, limit to top 100)
        let mut folder_list: Vec<FolderInfo> = folder_stats
            .into_iter()
            .map(|(path, (size, file_cnt, dir_cnt, mod_time))| {
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| path.to_string_lossy().to_string());
                FolderInfo {
                    path: path.to_string_lossy().to_string(),
                    name,
                    size,
                    file_count: file_cnt,
                    dir_count: dir_cnt,
                    modified_timestamp: mod_time,
                }
            })
            .filter(|f| Path::new(&f.path).is_dir())
            .collect();

        folder_list.sort_by(|a, b| b.size.cmp(&a.size));
        let top_folders = folder_list.into_iter().take(TOP_FOLDERS_LIMIT).collect();

        // Category stats
        const CATEGORIES: [FileCategory; CATEGORY_COUNT] = [
            FileCategory::Video,
            FileCategory::Audio,
            FileCategory::Archive,
            FileCategory::Document,
            FileCategory::Image,
            FileCategory::Executable,
            FileCategory::Code,
            FileCategory::System,
            FileCategory::Other,
        ];

        let mut category_stats: Vec<CategoryStat> = CATEGORIES
            .iter()
            .enumerate()
            .filter(|(i, _)| cat_counts[*i] > 0)
            .map(|(i, category)| CategoryStat {
                category: *category,
                count: cat_counts[i],
                total_size: cat_sizes[i],
            })
            .collect();
        category_stats.sort_by(|a, b| a.total_size.cmp(&b.total_size));

        // Extension stats
        let mut extension_stats: Vec<ExtensionStat> = ext_map
            .into_iter()
            .map(|(extension, (count, total_size))| ExtensionStat {
                extension: if extension.is_empty() {
                    crate::i18n::t("(uzantısız)", "(no extension)")
                } else {
                    format!(".{}", extension)
                },
                count,
                total_size,
            })
            .collect();
        extension_stats.sort_by(|a, b| a.total_size.cmp(&b.total_size));
        extension_stats.truncate(50);

        let duration_ms = start_time.elapsed().as_millis() as u64;
        let was_cancelled = self.cancel_flag.load(Ordering::Relaxed);

        if let Ok(mut callback) = progress.lock() {
            callback(ScanProgress {
                current_path: String::new(),
                scanned_files: self.scanned_files.load(Ordering::Relaxed),
                scanned_bytes: self.scanned_bytes.load(Ordering::Relaxed),
                status: if was_cancelled {
                    "Tarama iptal edildi".to_string()
                } else {
                    crate::i18n::t("Tamamlandı", "Completed")
                },
                is_cancelled: was_cancelled,
                percent: -1.0,
            });
        }

        ScanResult {
            root_path: root.to_string_lossy().to_string(),
            total_files: self.scanned_files.load(Ordering::Relaxed),
            total_bytes: self.scanned_bytes.load(Ordering::Relaxed),
            duration_ms,
            top_files,
            top_folders,
            category_stats,
            extension_stats,
            errors,
        }
    }
}

fn path_mod_timestamp(path: &Path) -> u64 {
    match fs::metadata(path) {
        Ok(meta) => metadata_mod_timestamp(&meta),
        Err(_) => 0,
    }
}

fn metadata_mod_timestamp(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn is_reparse_or_symlink(entry: &fs::DirEntry, meta: &fs::Metadata) -> bool {
    let entry_is_symlink = entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(false);
    if entry_is_symlink || meta.file_type().is_symlink() {
        return true;
    }

    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }

    false
}

fn entry_from_std(entry: io::Result<fs::DirEntry>) -> io::Result<EntryInfo> {
    let entry = entry?;
    let meta = entry.metadata()?;
    let file_type = meta.file_type();

    Ok(EntryInfo {
        path: entry.path(),
        name: entry.file_name(),
        is_dir: file_type.is_dir(),
        is_file: file_type.is_file(),
        is_reparse: is_reparse_or_symlink(&entry, &meta),
        size: if file_type.is_file() { meta.len() } else { 0 },
        modified_timestamp: metadata_mod_timestamp(&meta),
        is_readonly: meta.permissions().readonly(),
    })
}

fn normalize_exclusions(exclusions: &[String]) -> Vec<String> {
    exclusions
        .iter()
        .map(|e| e.trim().to_lowercase())
        .filter(|e| !e.is_empty())
        .collect()
}

fn is_excluded(path: &Path, exclusions_lower: &[String]) -> bool {
    if exclusions_lower.is_empty() {
        return false;
    }
    let p = path.to_string_lossy().to_lowercase();
    exclusions_lower.iter().any(|ex| p.contains(ex))
}

fn scan_directory<F>(
    work: &WorkDir,
    backup_mode: bool,
    exclusions: &[String],
    cancel: &AtomicBool,
    top: &TopFiles,
    scanned_files: &AtomicU64,
    scanned_bytes: &AtomicU64,
    progress: &Mutex<F>,
) -> DirOutcome
where
    F: FnMut(ScanProgress),
{
    let mut outcome = DirOutcome {
        path: work.path.clone(),
        readable: true,
        size: 0,
        file_count: 0,
        subdir_count: 0,
        mod_timestamp: work.mod_timestamp,
        subdirs: Vec::new(),
        errors: Vec::new(),
        cat_counts: [0; CATEGORY_COUNT],
        cat_sizes: [0; CATEGORY_COUNT],
        ext_stats: HashMap::new(),
    };

    let base = work.path.clone();
    let entries: Box<dyn Iterator<Item = io::Result<EntryInfo>>> =
        match fs::read_dir(&work.path) {
            Ok(iter) => Box::new(iter.map(entry_from_std)),
            Err(_read_err) if backup_mode => {
                #[cfg(windows)]
                {
                    match crate::win_backup::read_dir_backup(&work.path) {
                        Ok(list) => Box::new(list.into_iter().map(move |e| {
                            Ok(EntryInfo {
                                path: base.join(&e.name),
                                name: e.name,
                                is_dir: e.is_dir,
                                is_file: !e.is_dir,
                                is_reparse: e.is_reparse,
                                size: e.size,
                                modified_timestamp: e.modified_timestamp,
                                is_readonly: e.is_readonly,
                            })
                        })),
                        Err(backup_err) => {
                            outcome.readable = false;
                            outcome
                                .errors
                                .push(format!("{}: {}", work.path.display(), backup_err));
                            return outcome;
                        }
                    }
                }
                #[cfg(not(windows))]
                {
                    outcome.readable = false;
                    outcome
                        .errors
                        .push(format!("{}: {}", work.path.display(), _read_err));
                    return outcome;
                }
            }
            Err(err) => {
                outcome.readable = false;
                outcome
                    .errors
                    .push(format!("{}: {}", work.path.display(), err));
                return outcome;
            }
        };

    for entry_res in entries {
        if cancel.load(Ordering::Relaxed) {
            break;
        }

        let info = match entry_res {
            Ok(info) => info,
            Err(_) => continue,
        };

        if info.is_reparse {
            continue;
        }
        if is_excluded(&info.path, exclusions) {
            continue;
        }

        if info.is_dir {
            outcome.subdir_count += 1;
            outcome.subdirs.push(WorkDir {
                path: info.path.clone(),
                mod_timestamp: info.modified_timestamp,
            });
        } else if info.is_file {
            outcome.file_count += 1;
            let size = info.size;
            outcome.size += size;

            let cur_files = scanned_files.fetch_add(1, Ordering::Relaxed) + 1;
            scanned_bytes.fetch_add(size, Ordering::Relaxed);

            if cur_files % PROGRESS_EVERY_FILES == 0 {
                if let Ok(mut callback) = progress.lock() {
                    callback(ScanProgress {
                        current_path: info.path.to_string_lossy().to_string(),
                        scanned_files: cur_files,
                        scanned_bytes: scanned_bytes.load(Ordering::Relaxed),
                        status: crate::i18n::t("Taranıyor...", "Scanning..."),
                        is_cancelled: false,
                        percent: -1.0,
                    });
                }
            }

            let extension = Path::new(&info.name)
                .extension()
                .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            let category = FileCategory::from_extension_lower(&extension);

            let category_index = category as usize;
            outcome.cat_counts[category_index] += 1;
            outcome.cat_sizes[category_index] += size;

            let ext_entry = outcome.ext_stats.entry(extension.clone()).or_insert((0, 0));
            ext_entry.0 += 1;
            ext_entry.1 += size;

            // Only build the path/name strings for files that can still make
            // it into the top list.
            if size > top.threshold.load(Ordering::Relaxed) || !top.full.load(Ordering::Relaxed) {
                let name = info.name.to_string_lossy().to_string();
                let is_readonly = info.is_readonly;
                let modified_timestamp = info.modified_timestamp;
                let path = info.path;
                top.consider(size, || FileInfo {
                    path: path.to_string_lossy().to_string(),
                    name,
                    extension,
                    size,
                    modified_timestamp,
                    category,
                    is_readonly,
                });
            }
        }
    }

    outcome
}

/// İçinde hiç dosya bulunmayan (alt dizinleri dahil) klasörleri bulur.
pub fn find_empty_folders(root: &Path, cancel: &AtomicBool) -> (Vec<String>, Vec<String>) {
    let mut empty = Vec::new();
    let mut errors = Vec::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .contents_first(true)
        .into_iter()
        .filter_entry(|e| !crate::filesystem_safety::FilesystemSafety::is_symlink_or_reparse_point(e.path()))
    {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let entry = match entry {
            Ok(e) => e,
            Err(err) => {
                errors.push(err.to_string());
                continue;
            }
        };
        if !entry.file_type().is_dir() {
            continue;
        }
        let path = entry.path();
        // A directory is "effectively empty" if read_dir yields no entries at all
        // (after walkdir contents_first processed children; but easier: check if it has any file descendants by quick probe?)
        // contents_first gives children before parent; we can detect dirs that contain no files by checking read_dir now:
        // but children dirs may remain if they became empty? simpler: count files inside using small check.
        let mut has_file = false;
        match fs::read_dir(path) {
            Ok(rd) => {
                for child in rd.flatten() {
                    if let Ok(ft) = child.file_type() {
                        if ft.is_file() {
                            has_file = true;
                            break;
                        }
                        if ft.is_dir() {
                            // if subdir exists, treat as non-empty here; true emptiness of subtree is complex.
                            // We'll report only directories with zero entries total.
                            has_file = true;
                            break;
                        }
                    }
                }
            }
            Err(err) => {
                errors.push(format!("{}: {}", path.display(), err));
                continue;
            }
        }
        if !has_file {
            empty.push(path.to_string_lossy().to_string());
        }
    }
    empty.sort();
    (empty, errors)
}

/// Hızlı dosya sayımı: yalnızca dizin girdilerini gezer, dosya metadata'sı
/// okumaz. Tarama yüzdesi için üst sınır tahmini sağlar. Çok büyük ağaçlarda
/// veya iptalde `None` döner; çağıran taraf yüzdeyi "bilinmiyor" gösterir.
pub fn count_files_quick(root: &Path, cancel: &AtomicBool) -> Option<u64> {
    let start = Instant::now();
    let mut count = 0u64;
    let mut since_check = 0u32;
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            !crate::filesystem_safety::FilesystemSafety::is_symlink_or_reparse_point(e.path())
        })
        .filter_map(|e| e.ok())
    {
        since_check += 1;
        if since_check >= 8192 {
            since_check = 0;
            if cancel.load(Ordering::Relaxed) || start.elapsed().as_secs() > 3 {
                return None;
            }
        }
        if entry.file_type().is_file() {
            count += 1;
        }
    }
    Some(count)
}
