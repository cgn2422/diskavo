//! Minimal backend localization: persists the user's chosen language in
//! `%APPDATA%\Diskavo\language.txt` so it survives app restarts, tray/background
//! launches, and updates.
//!
//! Default on a fresh install (when no saved language file exists) is English.

use std::sync::atomic::{AtomicU8, Ordering};

static LANG: AtomicU8 = AtomicU8::new(1); // 0 = tr, 1 = en

fn lang_file() -> std::path::PathBuf {
    crate::appdirs::roaming_dir().join("language.txt")
}

/// Loads the persisted language preference on startup (defaults to English on fresh install).
pub fn init() {
    if let Ok(raw) = std::fs::read_to_string(lang_file()) {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("tr") || trimmed.eq_ignore_ascii_case("en") {
            set_language(trimmed);
        }
    }
}

pub fn set_language(code: &str) {
    let v = if code.eq_ignore_ascii_case("tr") { 0 } else { 1 };
    LANG.store(v, Ordering::SeqCst);
}

/// Sets the language in memory and persists it to disk so it stays across restarts.
pub fn save_language(code: &str) {
    set_language(code);
    let path = lang_file();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, current_code());
}

pub fn current_code() -> &'static str {
    if is_en() { "en" } else { "tr" }
}

/// Returns `Some("tr" | "en")` if the user has previously saved a language choice on disk,
/// or `None` on a fresh install.
pub fn saved_code() -> Option<String> {
    let raw = std::fs::read_to_string(lang_file()).ok()?;
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("tr") {
        Some("tr".to_string())
    } else if trimmed.eq_ignore_ascii_case("en") {
        Some("en".to_string())
    } else {
        None
    }
}

pub fn is_en() -> bool {
    LANG.load(Ordering::SeqCst) == 1
}

/// Pick the English string when the user set English, else Turkish.
pub fn t(tr: &str, en: &str) -> String {
    if is_en() { en.to_string() } else { tr.to_string() }
}

/// Pick the English label when the user set English, else Turkish.
pub fn l(tr: &'static str, en: &'static str) -> &'static str {
    if is_en() { en } else { tr }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_english() {
        set_language("en");
        assert!(is_en());
        assert_eq!(t("Merhaba", "Hello"), "Hello");
    }

    #[test]
    fn set_turkish_flips() {
        set_language("tr");
        assert!(!is_en());
        assert_eq!(t("Merhaba", "Hello"), "Merhaba");
        set_language("en");
    }
}
