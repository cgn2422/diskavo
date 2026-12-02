use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Instant, UNIX_EPOCH};
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::filesystem_safety::FilesystemSafety;
use crate::models::{DuplicateGroup, DuplicateResult, FileCategory, FileInfo, ScanProgress};

pub struct DuplicateDetector {
    cancel_flag: Arc<AtomicBool>,
}

impl DuplicateDetector {
    pub fn new(cancel_flag: Arc<AtomicBool>) -> Self {
        Self { cancel_flag }
    }

    /// Computes partial SHA-256 hash of the first 4KB of a file.
    pub fn compute_prefix_hash(path: &Path) -> std::io::Result<String> {
        let file = File::open(path)?;
        let mut reader = BufReader::new(file);
        let mut buffer = [0u8; 4096];
        let bytes_read = reader.read(&mut buffer)?;

        let mut hasher = Sha256::new();
        hasher.update(&buffer[..bytes_read]);
        let result = hasher.finalize();
        Ok(hex::encode(result))
    }

    /// Computes full SHA-256 hash in 64KB streaming chunks.
    pub fn compute_full_hash(path: &Path, cancel_flag: &AtomicBool) -> std::io::Result<Option<String>> {
        let file = File::open(path)?;
        let mut reader = BufReader::with_capacity(64 * 1024, file);
        let mut buffer = [0u8; 64 * 1024];
        let mut hasher = Sha256::new();

        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                return Ok(None);
            }
            let bytes_read = reader.read(&mut buffer)?;
            if bytes_read == 0 {
                break;
            }
            hasher.update(&buffer[..bytes_read]);
        }

        let result = hasher.finalize();
        Ok(Some(hex::encode(result)))
    }

    /// Detects duplicate files under root folder with minimum size filter.
    pub fn find_duplicates<F>(
        &self,
        root: &Path,
        min_size_bytes: u64,
        mut progress_callback: F,
    ) -> DuplicateResult
    where
        F: FnMut(ScanProgress),
    {
        let start_time = Instant::now();
        let mut size_map: HashMap<u64, Vec<FileInfo>> = HashMap::new();
        let mut total_files_scanned = 0u64;
        let mut total_bytes_scanned = 0u64;

        // Yüzde hesabı için hızlı ön-sayıım (metadata okumaz).
        let total_est = crate::scanner::count_files_quick(root, &self.cancel_flag);
        let mut visited_files = 0u64;

        progress_callback(ScanProgress {
            current_path: root.to_string_lossy().to_string(),
            scanned_files: 0,
            scanned_bytes: 0,
            status: crate::i18n::t("Aşama 1/3: Dosyalar taranıyor ve boyutlarına göre gruplanıyor...", "Stage 1/3: Scanning files and grouping by size..."),
            is_cancelled: false,
            percent: -1.0,
        });

        // Phase 1: Collect files and group by exact size
        for entry in WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !FilesystemSafety::is_symlink_or_reparse_point(e.path()))
            .filter_map(|e| e.ok())
        {
            if self.cancel_flag.load(Ordering::Relaxed) {
                break;
            }

            if !entry.file_type().is_file() {
                continue;
            }
            visited_files += 1;

            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };

            let size = meta.len();
            if size < min_size_bytes || size == 0 {
                continue;
            }

            total_files_scanned += 1;
            total_bytes_scanned += size;

            if visited_files % 250 == 0 {
                progress_callback(ScanProgress {
                    current_path: entry.path().to_string_lossy().to_string(),
                    scanned_files: total_files_scanned,
                    scanned_bytes: total_bytes_scanned,
                    status: crate::i18n::t("Aşama 1/3: Boyut adayları belirleniyor...", "Stage 1/3: Determining size candidates..."),
                    is_cancelled: false,
                    percent: phase_percent(total_est, visited_files, 50.0),
                });
            }

            let mut mod_timestamp = 0u64;
            if let Ok(mod_time) = meta.modified() {
                if let Ok(d) = mod_time.duration_since(UNIX_EPOCH) {
                    mod_timestamp = d.as_secs();
                }
            }

            let path = entry.path().to_path_buf();
            let name = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let extension = path
                .extension()
                .map(|s| s.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let category = FileCategory::from_extension(&extension);
            let is_readonly = meta.permissions().readonly();

            let file_info = FileInfo {
                path: path.to_string_lossy().to_string(),
                name,
                extension,
                size,
                modified_timestamp: mod_timestamp,
                category,
                is_readonly,
            };

            size_map.entry(size).or_default().push(file_info);
        }

        // Filter out unique sizes
        let candidate_groups: Vec<(u64, Vec<FileInfo>)> = size_map
            .into_iter()
            .filter(|(_, files)| files.len() > 1)
            .collect();

        // Phase 2: Prefix hash verification
        let mut prefix_groups: HashMap<(u64, String), Vec<FileInfo>> = HashMap::new();
        let total_prefix_candidates: usize = candidate_groups.iter().map(|(_, fs)| fs.len()).sum();
        let mut checked_prefix_count = 0;

        for (size, files) in candidate_groups {
            if self.cancel_flag.load(Ordering::Relaxed) {
                break;
            }

            for file in files {
                if self.cancel_flag.load(Ordering::Relaxed) {
                    break;
                }

                checked_prefix_count += 1;
                if checked_prefix_count % 20 == 0 {
                    progress_callback(ScanProgress {
                        current_path: file.path.clone(),
                        scanned_files: checked_prefix_count,
                        scanned_bytes: total_bytes_scanned,
                        status: crate::i18n::t(
                            &format!(
                                "Aşama 2/3: Hızlı ön-içerik doğrulaması ({}/{})",
                                checked_prefix_count, total_prefix_candidates
                            ),
                            &format!(
                                "Stage 2/3: Quick pre-content verification ({}/{})",
                                checked_prefix_count, total_prefix_candidates
                            ),
                        ),
                        is_cancelled: false,
                        percent: if total_prefix_candidates > 0 {
                            (50.0
                                + 30.0 * checked_prefix_count as f64
                                    / total_prefix_candidates as f64)
                                .min(80.0)
                        } else {
                            -1.0
                        },
                    });
                }

                let p = Path::new(&file.path);
                if let Ok(prefix_hash) = Self::compute_prefix_hash(p) {
                    prefix_groups
                        .entry((size, prefix_hash))
                        .or_default()
                        .push(file);
                }
            }
        }

        // Phase 3: Full SHA-256 streaming hash for matched prefixes
        let mut full_hash_groups: HashMap<(u64, String), Vec<FileInfo>> = HashMap::new();
        let final_candidates: Vec<Vec<FileInfo>> = prefix_groups
            .into_iter()
            .filter(|(_, files)| files.len() > 1)
            .map(|(_, files)| files)
            .collect();

        let total_full_candidates: usize = final_candidates.iter().map(|fs| fs.len()).sum();
        let mut processed_full_count = 0;

        for files in final_candidates {
            if self.cancel_flag.load(Ordering::Relaxed) {
                break;
            }

            for file in files {
                if self.cancel_flag.load(Ordering::Relaxed) {
                    break;
                }

                processed_full_count += 1;
                progress_callback(ScanProgress {
                    current_path: file.path.clone(),
                    scanned_files: processed_full_count as u64,
                    scanned_bytes: total_bytes_scanned,
                    status: crate::i18n::t(
                        &format!(
                            "Aşama 3/3: Tam SHA-256 hash hesaplanıyor ({}/{})",
                            processed_full_count, total_full_candidates
                        ),
                        &format!(
                            "Stage 3/3: Computing full SHA-256 hash ({}/{})",
                            processed_full_count, total_full_candidates
                        ),
                    ),
                    is_cancelled: false,
                    percent: if total_full_candidates > 0 {
                        (80.0
                            + 20.0 * processed_full_count as f64
                                / total_full_candidates as f64)
                            .min(100.0)
                    } else {
                        -1.0
                    },
                });

                let p = Path::new(&file.path);
                if let Ok(Some(full_hash)) = Self::compute_full_hash(p, &self.cancel_flag) {
                    full_hash_groups
                        .entry((file.size, full_hash))
                        .or_default()
                        .push(file);
                }
            }
        }

        // Build duplicate groups
        let mut groups: Vec<DuplicateGroup> = Vec::new();
        let mut total_duplicate_files = 0;
        let mut total_wasted_bytes = 0u64;

        for ((size, hash), files) in full_hash_groups {
            if files.len() > 1 {
                let count = files.len();
                let wasted = (count as u64 - 1) * size;
                total_duplicate_files += count;
                total_wasted_bytes += wasted;

                groups.push(DuplicateGroup {
                    hash,
                    size,
                    wasted_bytes: wasted,
                    files,
                });
            }
        }

        // Sort groups by wasted bytes descending
        groups.sort_by(|a, b| b.wasted_bytes.cmp(&a.wasted_bytes));

        let duration_ms = start_time.elapsed().as_millis() as u64;

        progress_callback(ScanProgress {
            current_path: String::new(),
            scanned_files: total_files_scanned,
            scanned_bytes: total_bytes_scanned,
            status: if self.cancel_flag.load(Ordering::Relaxed) {
                crate::i18n::t("Yinelenen arama iptal edildi", "Duplicate search cancelled")
            } else {
                crate::i18n::t("Yinelenen arama tamamlandı", "Duplicate search complete")
            },
            is_cancelled: self.cancel_flag.load(Ordering::Relaxed),
            percent: if self.cancel_flag.load(Ordering::Relaxed) {
                -1.0
            } else {
                100.0
            },
        });

        DuplicateResult {
            root_path: root.to_string_lossy().to_string(),
            total_duplicate_groups: groups.len(),
            total_duplicate_files,
            total_wasted_bytes,
            duration_ms,
            groups,
        }
    }
}

/// 1. aşama yüzdesi: ön-sayımdaki toplam dosyaya göre 0-`cap` aralığı.
/// Ön-sayımsız durumda -1 döner (belirsiz ilerleme çubuğu).
fn phase_percent(total_est: Option<u64>, seen: u64, cap: f64) -> f64 {
    match total_est {
        Some(t) if t > 0 => (seen as f64 / t as f64 * cap).min(cap),
        _ => -1.0,
    }
}
