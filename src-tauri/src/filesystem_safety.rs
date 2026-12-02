use std::path::{Component, Path, PathBuf};
use std::fs;
use std::time::UNIX_EPOCH;

/// Directories that are critical ONLY when they sit directly under a volume root
/// (e.g. `C:\Windows`, `D:\Program Files`). A user folder such as
/// `D:\Projeler\boot` or `E:\Yedek\Recovery` is intentionally NOT blocked.
const ROOT_LEVEL_CRITICAL_DIRS: &[&str] = &[
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "system volume information",
    "recovery",
    "$recycle.bin",
    "$windows.~bt",
    "$windows.~ws",
    "$winreagent",
    "boot",
    "efi",
];

/// Directory names that are unique to Windows internals and are blocked at any depth.
const ANY_DEPTH_CRITICAL_DIRS: &[&str] = &["system32", "syswow64", "winsxs"];

const CRITICAL_SYSTEM_FILES: &[&str] = &[
    "pagefile.sys",
    "swapfile.sys",
    "hiberfil.sys",
    "dumpstack.log",
    "bootmgr",
    "bootnxt",
    "ntldr",
    "ntdetect.com",
    "usrclass.dat",
];

/// Registry hive files (`NTUSER.DAT`, `ntuser.dat.LOG1`, `NTUSER.DAT{guid}.TM.blf` ...).
const CRITICAL_FILE_PREFIXES: &[&str] = &["ntuser.dat", "usrclass.dat"];

/// Sensitive per-user Windows stores (DPAPI keys, credentials, certificates, vault).
const SENSITIVE_PATH_SEGMENTS: &[&str] = &[
    r"\microsoft\protect\",
    r"\microsoft\crypto\",
    r"\microsoft\credentials\",
    r"\microsoft\vault\",
    r"\microsoft\systemcertificates\",
];

pub struct FilesystemSafety;

impl FilesystemSafety {
    /// Normalizes a path string, removing trailing slashes and converting forward slashes.
    pub fn normalize_path(path: &Path) -> PathBuf {
        let mut components = Vec::new();
        for comp in path.components() {
            components.push(comp.as_os_str());
        }
        components.iter().collect()
    }

    /// Checks whether the given path points to or is inside a critical Windows system location.
    ///
    /// The check runs twice: once on the path exactly as given and once on its
    /// canonical form. Canonicalization expands 8.3 short names
    /// (`C:\PROGRA~1` -> `C:\Program Files`), resolves `..` / relative
    /// segments and parent junctions, so lexical tricks cannot bypass the guard.
    pub fn is_critical_system_path(path: &Path) -> bool {
        if Self::is_critical_lexical(path) {
            return true;
        }
        if let Ok(canon) = dunce_canonicalize(path) {
            if Self::is_critical_lexical(&canon) {
                return true;
            }
        }
        false
    }

    fn is_critical_lexical(path: &Path) -> bool {
        let mut has_anchor = false;
        let mut parts: Vec<String> = Vec::new();
        for comp in path.components() {
            match comp {
                Component::Prefix(_) | Component::RootDir => has_anchor = true,
                Component::Normal(n) => parts.push(n.to_string_lossy().to_lowercase()),
                Component::CurDir | Component::ParentDir => {}
            }
        }

        // 1. Volume roots: `C:`, `C:\`, `d:/`, `\\?\C:\`
        if parts.is_empty() {
            return has_anchor;
        }

        // 2. Critical file names / registry hives
        if let Some(name) = parts.last() {
            if CRITICAL_SYSTEM_FILES.contains(&name.as_str())
                || CRITICAL_FILE_PREFIXES.iter().any(|p| name.starts_with(p))
            {
                return true;
            }
        }

        // 3. Critical directories directly under a volume root
        if has_anchor && ROOT_LEVEL_CRITICAL_DIRS.contains(&parts[0].as_str()) {
            return true;
        }

        // 4. Windows-internal directory names at any depth
        if parts
            .iter()
            .any(|p| ANY_DEPTH_CRITICAL_DIRS.contains(&p.as_str()))
        {
            return true;
        }

        // 5. Sensitive per-user stores and shell internals
        let mut normalized = String::from('\\');
        normalized.push_str(&parts.join("\\"));
        normalized.push('\\');
        if SENSITIVE_PATH_SEGMENTS.iter().any(|s| normalized.contains(s)) {
            return true;
        }
        if normalized.contains(r"\appdata\local\microsoft\windows\")
            && !normalized.contains(r"\temp\")
            && !normalized.contains(r"\crashdumps\")
            && (normalized.contains(r"\inetcookies\") || normalized.contains(r"\webcache\"))
        {
            return true;
        }

        false
    }

    /// Returns true when the path lives inside ANOTHER user's profile
    /// (e.g. `C:\Users\Baska`), which Diskavo must never touch even when
    /// running elevated. The current user's profile and `C:\Users\Public` are allowed.
    pub fn is_foreign_user_profile_path(path: &Path) -> bool {
        let Some(profile) = std::env::var_os("USERPROFILE").map(PathBuf::from) else {
            return false;
        };
        Self::is_foreign_user_profile_path_for(path, &profile)
    }

    /// Testable core of [`Self::is_foreign_user_profile_path`].
    pub fn is_foreign_user_profile_path_for(path: &Path, own_profile: &Path) -> bool {
        let Some(users_root) = own_profile.parent() else {
            return false;
        };
        let canon = dunce_canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let lower = |p: &Path| {
            let mut s = p.to_string_lossy().to_lowercase().replace('/', "\\");
            if !s.ends_with('\\') {
                s.push('\\');
            }
            s
        };
        let target = lower(&canon);
        let root = lower(users_root);
        if !target.starts_with(&root) || target == root {
            return false;
        }
        let own = lower(own_profile);
        let public = format!(r"{}public\", root);
        !(target.starts_with(&own) || target.starts_with(&public))
    }

    /// Verifies if a path is safe to target inside a designated root folder.
    /// Prevents path traversal out of the chosen root directory.
    pub fn is_safe_within_root(target: &Path, root: &Path) -> bool {
        if let (Ok(canon_target), Ok(canon_root)) = (dunce_canonicalize(target), dunce_canonicalize(root)) {
            canon_target.starts_with(canon_root)
        } else {
            // Fallback for paths that might not be fully canonicalized yet
            let t_str = target.to_string_lossy().to_lowercase().replace('/', "\\");
            let mut r_str = root.to_string_lossy().to_lowercase().replace('/', "\\");
            if !r_str.ends_with('\\') {
                r_str.push('\\');
            }
            // Component boundary: "...\DeepClean2" must not match root "...\DeepClean"
            t_str.starts_with(&r_str) || t_str == r_str.trim_end_matches('\\')
        }
    }

    /// Checks if a directory or file is a symlink or reparse point (junction).
    /// Used during scanner traversal to prevent circular loops or jumping into outside mounts.
    pub fn is_symlink_or_reparse_point(path: &Path) -> bool {
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() {
                return true;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                // FILE_ATTRIBUTE_REPARSE_POINT = 0x00000400
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
                if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                    return true;
                }
            }
        }
        false
    }

    /// Verifies that a file still exists, is not modified since scan, and is safe before deleting or moving.
    pub fn verify_file_for_action(
        path: &Path,
        expected_size: Option<u64>,
        expected_modified: Option<u64>,
    ) -> Result<(), String> {
        // 1. Critical path guard
        if Self::is_critical_system_path(path) {
            return Err(crate::i18n::t(
                &format!(
                    "GÜVENLİK ENGELİ: '{}' kritik bir Windows sistem konumudur ve üzerinde işlem yapılamaz.",
                    path.display()
                ),
                &format!(
                    "SECURITY BLOCK: '{}' is a critical Windows system location and cannot be acted on.",
                    path.display()
                ),
            ));
        }

        // 1b. Other users' profiles are off-limits
        if Self::is_foreign_user_profile_path(path) {
            return Err(crate::i18n::t(
                &format!(
                    "GÜVENLİK ENGELİ: '{}' başka bir kullanıcının profil klasöründedir ve üzerinde işlem yapılamaz.",
                    path.display()
                ),
                &format!(
                    "SECURITY BLOCK: '{}' is another user's profile folder and cannot be acted on.",
                    path.display()
                ),
            ));
        }

        // 2. Existence check
        if !path.exists() {
            return Err(crate::i18n::t(&format!("Dosya bulunamadı: '{}'", path.display()), &format!("File not found: '{}'", path.display())));
        }

        // 3. Symlink/Junction guard: Do not delete reparse point targets accidentally
        if Self::is_symlink_or_reparse_point(path) {
            return Err(crate::i18n::t(
                &format!(
                    "GÜVENLİK ENGELİ: '{}' bir sembolik bağ veya junction noktasıdır. Yanlışlıkla hedef dosyanın etkilenmesini önlemek için işlem durduruldu.",
                    path.display()
                ),
                &format!(
                    "SECURITY BLOCK: '{}' is a symbolic link or junction point. The operation was stopped to avoid affecting the target file by accident.",
                    path.display()
                ),
            ));
        }

        // 4. Metadata verification (race condition / modified since scan protection)
        let meta = fs::metadata(path).map_err(|e| crate::i18n::t(&format!("Dosya bilgileri okunamadı: {}", e), &format!("Could not read file info: {}", e)))?;

        if !meta.is_file() {
            return Err(crate::i18n::t(&format!("Belirtilen yol bir dosya değil: '{}'", path.display()), &format!("The given path is not a file: '{}'", path.display())));
        }

        if let Some(exp_size) = expected_size {
            if meta.len() != exp_size {
                return Err(crate::i18n::t(
                    &format!(
                        "Dosya boyutu taramadan sonra değişmiş! (Beklenen: {} bayt, Güncel: {} bayt). İşlem iptal edildi.",
                        exp_size,
                        meta.len()
                    ),
                    &format!(
                        "The file size changed after the scan! (Expected: {} bytes, Current: {} bytes). Operation cancelled.",
                        exp_size,
                        meta.len()
                    ),
                ));
            }
        }

        if let Some(exp_mod) = expected_modified {
            if let Ok(mod_time) = meta.modified() {
                if let Ok(duration) = mod_time.duration_since(UNIX_EPOCH) {
                    let cur_mod = duration.as_secs();
                    if cur_mod != exp_mod {
                        return Err(crate::i18n::t(
                            "Dosya son değiştirilme tarihi taramadan sonra değişmiş! İşlem güvenlik gereği iptal edildi.",
                            "The file's last modified time changed after the scan! The operation was cancelled for safety.",
                        ));
                    }
                }
            }
        }

        Ok(())
    }
}

/// Helper that canonicalizes without UNC prefix when possible on Windows for cleaner paths.
pub fn dunce_canonicalize<P: AsRef<Path>>(path: P) -> std::io::Result<PathBuf> {
    let p = fs::canonicalize(path)?;
    let s = p.to_string_lossy();
    if s.starts_with(r"\\?\") {
        Ok(PathBuf::from(&s[4..]))
    } else {
        Ok(p)
    }
}
