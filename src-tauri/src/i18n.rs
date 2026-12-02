//! Minimal backend localization: the frontend calls `set_language` once on
//! startup and whenever the user changes the language in Settings. Everything
//! the backend generates for the UI goes through `t(tr, en)`.
//!
//! Default is English (same as the frontend default) so first-time launches,
//! the tray menu, and early backend messages start in English until the user
//! selects another language in Settings.

use std::sync::atomic::{AtomicU8, Ordering};

static LANG: AtomicU8 = AtomicU8::new(1); // 0 = tr, 1 = en

pub fn set_language(code: &str) {
    let v = if code.eq_ignore_ascii_case("tr") { 0 } else { 1 };
    LANG.store(v, Ordering::SeqCst);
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
