//! Minimal backend localization: the frontend calls `set_language` once on
//! startup and whenever the user changes the language in Settings. Everything
//! the backend generates for the UI goes through `t(tr, en)`.
//!
//! Default is Turkish (same as the frontend default) so existing tests and
//! existing installs keep behaving identically until the frontend sends the
//! current language.

use std::sync::atomic::{AtomicU8, Ordering};

static LANG: AtomicU8 = AtomicU8::new(0); // 0 = tr, 1 = en

pub fn set_language(code: &str) {
    let v = if code.eq_ignore_ascii_case("en") { 1 } else { 0 };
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
    fn default_is_turkish() {
        assert!(!is_en());
        assert_eq!(t("Merhaba", "Hello"), "Merhaba");
    }

    #[test]
    fn set_english_flips() {
        set_language("en");
        assert!(is_en());
        assert_eq!(t("Merhaba", "Hello"), "Hello");
        set_language("tr");
    }
}
