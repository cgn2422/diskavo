//! Akıllı Düzenleyici: yerel (internetsiz, model indirmesiz) dosya sınıflandırma, güvenli taşıma ve geri alma.
//!
//! Tasarım ilkeleri:
//! - Yalnızca seçilen klasörün DOĞRUDAN içindeki dosyalar düzenlenir; alt klasörlere (proje, yedek,
//!   kullanıcının kendi düzeni) dokunulmaz.
//! - Önce plan (hiçbir şey taşınmaz), sonra kullanıcı onayıyla uygulama.
//! - Her taşıma kalıcı bir defterde (`organizer_history.json`) tutulur; tek tıkla geri alınabilir.
//! - Taşıma `fs::rename` ile yapılır (aynı klasör ağacı içinde, veri kopyalanmaz/silinmez).
//! - Hedefte aynı ad varsa üzerine yazılmaz, `ad (1).uzantı` biçiminde yeni ad verilir.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::filesystem_safety::{dunce_canonicalize, FilesystemSafety};
use crate::i18n::t;

// ------------------------------------------------------------------ sınıflar

struct Cat {
    id: &'static str,
    parent: Option<(&'static str, &'static str)>,
    name: (&'static str, &'static str),
    year: bool,
}

const DOCS: Option<(&str, &str)> = Some(("Belgeler", "Documents"));

const CATS: &[Cat] = &[
    Cat { id: "invoice", parent: DOCS, name: ("Faturalar ve Makbuzlar", "Invoices and Receipts"), year: false },
    Cat { id: "contract", parent: DOCS, name: ("Sözleşmeler", "Contracts"), year: false },
    Cat { id: "official", parent: DOCS, name: ("Resmî Evraklar", "Official Documents"), year: false },
    Cat { id: "cv", parent: DOCS, name: ("CV ve Başvurular", "CVs and Applications"), year: false },
    Cat { id: "school", parent: DOCS, name: ("Okul ve Akademik", "School and Academic"), year: false },
    Cat { id: "pdf", parent: DOCS, name: ("PDF Dosyaları", "PDF Files"), year: false },
    Cat { id: "writing", parent: DOCS, name: ("Yazılar", "Writings"), year: false },
    Cat { id: "sheet", parent: DOCS, name: ("Tablolar", "Spreadsheets"), year: false },
    Cat { id: "slides", parent: DOCS, name: ("Sunumlar", "Presentations"), year: false },
    Cat { id: "photo", parent: None, name: ("Fotoğraflar", "Photos"), year: true },
    Cat { id: "screenshot", parent: None, name: ("Ekran Görüntüleri", "Screenshots"), year: true },
    Cat { id: "wa_image", parent: None, name: ("WhatsApp Görselleri", "WhatsApp Images"), year: false },
    Cat { id: "image", parent: None, name: ("Görseller", "Images"), year: false },
    Cat { id: "design", parent: None, name: ("Tasarım Dosyaları", "Design Files"), year: false },
    Cat { id: "video", parent: None, name: ("Videolar", "Videos"), year: true },
    Cat { id: "screenrec", parent: None, name: ("Ekran Kayıtları", "Screen Recordings"), year: true },
    Cat { id: "wa_video", parent: None, name: ("WhatsApp Videoları", "WhatsApp Videos"), year: false },
    Cat { id: "music", parent: None, name: ("Müzik", "Music"), year: false },
    Cat { id: "voice", parent: None, name: ("Ses Notları", "Voice Notes"), year: false },
    Cat { id: "ebook", parent: None, name: ("Kitaplar", "Books"), year: false },
    Cat { id: "archive", parent: None, name: ("Arşivler", "Archives"), year: false },
    Cat { id: "diskimage", parent: None, name: ("Disk İmajları", "Disk Images"), year: false },
    Cat { id: "installer", parent: None, name: ("Kurulum Dosyaları", "Installers"), year: false },
    Cat { id: "code", parent: None, name: ("Kod ve Veri", "Code and Data"), year: false },
    Cat { id: "font", parent: None, name: ("Yazı Tipleri", "Fonts"), year: false },
    Cat { id: "model3d", parent: None, name: ("3D Modeller", "3D Models"), year: false },
    Cat { id: "torrent", parent: None, name: ("Torrentler", "Torrents"), year: false },
];

fn cat(id: &str) -> &'static Cat {
    CATS.iter().find(|c| c.id == id).expect("bilinmeyen kategori")
}

fn cat_label(c: &Cat) -> String {
    t(c.name.0, c.name.1)
}

/// Kategori için kökten itibaren göreli hedef klasör (ör. `Belgeler/Sözleşmeler`, `Fotoğraflar/2024`).
fn dest_rel(c: &Cat, year: Option<i32>, split_by_year: bool) -> PathBuf {
    let mut p = PathBuf::new();
    if let Some((tr, en)) = c.parent {
        p.push(t(tr, en));
    }
    p.push(cat_label(c));
    if c.year && split_by_year {
        if let Some(y) = year {
            p.push(y.to_string());
        }
    }
    p
}

// ------------------------------------------------------------------ metin yardımcıları

/// Küçük harfe çevirir ve Türkçe karakterleri ASCII'ye indirger ("Özgeçmiş" → "ozgecmis").
fn fold(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'İ' | 'I' | 'ı' | 'i' => 'i',
            'Ş' | 'ş' => 's',
            'Ğ' | 'ğ' => 'g',
            'Ü' | 'ü' => 'u',
            'Ö' | 'ö' => 'o',
            'Ç' | 'ç' => 'c',
            other => other.to_ascii_lowercase(),
        })
        .collect()
}

/// Harf/rakam sınırlarında da böler ("odev3" → ["odev", "3"]).
fn tokens(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    let mut prev_digit = false;
    for (i, c) in s.char_indices() {
        if c.is_ascii_alphanumeric() {
            let d = c.is_ascii_digit();
            match start {
                None => start = Some(i),
                Some(st) if d != prev_digit => {
                    out.push(&s[st..i]);
                    start = Some(i);
                }
                _ => {}
            }
            prev_digit = d;
        } else if let Some(st) = start.take() {
            out.push(&s[st..i]);
        }
    }
    if let Some(st) = start {
        out.push(&s[st..]);
    }
    out
}

const INVOICE: &[&str] = &["fatura", "invoice", "receipt", "dekont", "makbuz", "fis", "ekstre", "siparis", "order", "bill", "odeme"];
const CONTRACT: &[&str] = &["sozlesme", "contract", "agreement", "kira", "protokol", "taahhut", "vekalet"];
const OFFICIAL: &[&str] = &["kimlik", "pasaport", "passport", "ehliyet", "diploma", "transkript", "sgk", "vergi", "nufus", "sertifika", "certificate", "vize", "visa", "edevlet", "belge"];
const CV: &[&str] = &["cv", "ozgecmis", "resume", "motivasyon", "basvuru", "application"];
const SCHOOL: &[&str] = &["odev", "homework", "ders", "lecture", "sinav", "exam", "tez", "thesis", "makale", "paper", "assignment", "lab"];

const KEYWORD_SETS: &[(&str, &[&str])] = &[
    ("invoice", INVOICE),
    ("contract", CONTRACT),
    ("official", OFFICIAL),
    ("cv", CV),
    ("school", SCHOOL),
];

/// Anahtar sözcük eşleşmesi: kısa sözcükler (≤4) tam jeton, uzunlar önek olabilir.
fn keyword_in_tokens<'a>(toks: &[&str], set: &'a [&'a str]) -> Option<&'a str> {
    for kw in set {
        for tk in toks {
            if tk == kw || (kw.len() >= 5 && tk.starts_with(kw)) {
                return Some(kw);
            }
        }
    }
    None
}

const DOC_LIKE: &[&str] = &["pdf", "doc", "docx", "odt", "rtf", "txt", "md", "jpg", "jpeg", "png", "heic", "xls", "xlsx", "csv", "ods"];

// ------------------------------------------------------------------ sınıflandırma

#[derive(Debug, Clone)]
pub struct Classification {
    pub cat_id: &'static str,
    pub confidence: f32,
    pub reason: String,
}

fn ext_of(name: &str) -> String {
    Path::new(name).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

fn is_skippable_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "crdownload" | "part" | "partial" | "tmp" | "download" | "opdownload" => Some("Henüz inen/yarım dosya"),
        "lnk" | "url" => Some("Kısayol"),
        "ini" | "db" | "sys" | "dll" | "dat" | "lock" | "bak" => Some("Sistem/uygulama dosyası"),
        _ => None,
    }
}

/// Bir dosyayı yalnızca adına/uzantısına (ve varsa içerik metnine) bakarak sınıflandırır.
/// Tanınmayan uzantılar için `None` döner (dosyaya dokunulmaz).
pub fn classify(name: &str, content: Option<&str>) -> Option<Classification> {
    let ext = ext_of(name);
    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let folded_stem = fold(&stem);
    let toks = tokens(&folded_stem);
    let is_image_ext = matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "heic" | "heif" | "webp" | "gif" | "bmp" | "dng" | "cr2" | "nef" | "arw");
    let is_video_ext = matches!(ext.as_str(), "mp4" | "mkv" | "avi" | "mov" | "wmv" | "webm" | "m4v" | "flv" | "3gp");
    let is_audio_ext = matches!(ext.as_str(), "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "wma" | "opus");

    let mk = |id: &'static str, conf: f32, reason: String| Some(Classification { cat_id: id, confidence: conf, reason });

    // 1) Ad kalıpları: WhatsApp, ekran görüntüsü/kaydı
    if folded_stem.contains("whatsapp") || folded_stem.starts_with("ptt-") {
        if is_image_ext {
            return mk("wa_image", 0.95, t("Adında WhatsApp geçiyor (görsel)", "Name contains WhatsApp (image)"));
        }
        if is_video_ext {
            return mk("wa_video", 0.95, t("Adında WhatsApp geçiyor (video)", "Name contains WhatsApp (video)"));
        }
        if is_audio_ext {
            return mk("voice", 0.9, t("WhatsApp ses kaydı", "WhatsApp voice message"));
        }
    }
    let screenshot_name = folded_stem.starts_with("screenshot")
        || folded_stem.starts_with("screen shot")
        || folded_stem.starts_with("ekran goruntusu")
        || folded_stem.starts_with("snip")
        || folded_stem.starts_with("capture");
    if screenshot_name && is_image_ext {
        return mk("screenshot", 0.95, t("Ekran görüntüsü adı", "Screenshot file name"));
    }
    let screenrec_name = folded_stem.starts_with("screen recording") || folded_stem.starts_with("screenrecording") || folded_stem.starts_with("ekran kaydi") || folded_stem.starts_with("ekran kaydı");
    if screenrec_name && is_video_ext {
        return mk("screenrec", 0.95, t("Ekran kaydı adı", "Screen recording file name"));
    }

    // 2) Anahtar sözcüklerle belge alt türleri (ada göre)
    if DOC_LIKE.contains(&ext.as_str()) {
        for (id, set) in KEYWORD_SETS {
            if let Some(kw) = keyword_in_tokens(&toks, set) {
                return mk(id, 0.92, t(&format!("Dosya adında “{kw}” geçiyor"), &format!("File name contains “{kw}”")));
            }
        }
        // 3) İçerik ipucu (adda ipucu yoksa): en az 2 isabet
        if let Some(text) = content {
            let mut best: Option<(&'static str, usize, &str)> = None;
            for (id, set) in KEYWORD_SETS {
                let mut hits = 0usize;
                let mut first = "";
                for kw in *set {
                    if kw.len() >= 5 && text.contains(kw) {
                        hits += 1;
                        if first.is_empty() {
                            first = kw;
                        }
                    }
                }
                if hits >= 2 && best.map_or(true, |b| hits > b.1) {
                    best = Some((id, hits, first));
                }
            }
            if let Some((id, hits, kw)) = best {
                return mk(id, 0.7, t(&format!("İçerikte “{kw}” ve benzeri {hits} ipucu"), &format!("Content has {hits} hints such as “{kw}”")));
            }
        }
    }

    // 4) Kamera/telefon fotoğrafı kalıpları
    let camera_prefix = ["img", "dsc", "dscn", "dscf", "pxl", "photo", "mvimg", "p_"].iter().any(|p| folded_stem.starts_with(p));
    let date_stamp = folded_stem.len() >= 8 && folded_stem.chars().take(8).all(|c| c.is_ascii_digit());
    if matches!(ext.as_str(), "jpg" | "jpeg" | "heic" | "heif" | "dng" | "cr2" | "nef" | "arw") && (camera_prefix || date_stamp) {
        return mk("photo", 0.92, t("Kamera/telefon fotoğrafı adı", "Camera/phone photo name"));
    }

    // 5) Uzantıya göre
    let by_ext = |id: &'static str, conf: f32| mk(id, conf, t(&format!("Dosya türü .{ext}"), &format!("File type .{ext}")));
    match ext.as_str() {
        "jpg" | "jpeg" | "heic" | "heif" | "dng" | "cr2" | "nef" | "arw" => by_ext("photo", 0.8),
        "png" | "gif" | "webp" | "bmp" => by_ext("image", 0.6),
        "svg" | "psd" | "ai" | "fig" | "xd" | "sketch" | "eps" | "indd" => by_ext("design", 0.85),
        "mp4" | "mkv" | "avi" | "mov" | "wmv" | "webm" | "m4v" | "flv" | "3gp" => by_ext("video", 0.85),
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "wma" | "opus" => by_ext("music", 0.85),
        "pdf" => by_ext("pdf", 0.65),
        "doc" | "docx" | "odt" | "rtf" | "txt" | "md" => by_ext("writing", 0.65),
        "xls" | "xlsx" | "csv" | "ods" => by_ext("sheet", 0.8),
        "ppt" | "pptx" | "odp" | "key" => by_ext("slides", 0.85),
        "epub" | "mobi" | "azw3" => by_ext("ebook", 0.9),
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "bz2" | "xz" => by_ext("archive", 0.8),
        "iso" | "img" | "vhd" | "vhdx" => by_ext("diskimage", 0.9),
        "msi" | "msix" | "appx" | "apk" => by_ext("installer", 0.9),
        "exe" => {
            let setup_like = toks.iter().any(|tk| ["setup", "install", "installer", "kurulum", "x64", "x86", "win64", "win32"].contains(tk));
            by_ext("installer", if setup_like { 0.9 } else { 0.55 })
        }
        "json" | "xml" | "sql" | "yaml" | "yml" | "toml" | "py" | "js" | "ts" | "java" | "c" | "cpp" | "h" | "cs" | "go" | "rs" | "html" | "css" | "sh" | "bat" | "ps1" => by_ext("code", 0.65),
        "ttf" | "otf" | "woff" | "woff2" => by_ext("font", 0.9),
        "stl" | "obj" | "fbx" | "blend" | "3mf" => by_ext("model3d", 0.85),
        "torrent" => by_ext("torrent", 0.9),
        _ => None,
    }
}

// ------------------------------------------------------------------ içerik ipucu

/// Küçük bir içerik örneği okur (txt/md/csv/docx/pdf), katlanmış (ASCII, küçük harf) metin döndürür.
fn peek_text(path: &Path, ext: &str) -> Option<String> {
    match ext {
        "txt" | "md" | "csv" => {
            let mut buf = vec![0u8; 16 * 1024];
            let n = fs::File::open(path).ok()?.read(&mut buf).ok()?;
            Some(fold(&String::from_utf8_lossy(&buf[..n])))
        }
        "docx" => {
            let file = fs::File::open(path).ok()?;
            let mut zip = zip::ZipArchive::new(file).ok()?;
            let mut entry = zip.by_name("word/document.xml").ok()?;
            let mut raw = Vec::new();
            entry.by_ref().take(256 * 1024).read_to_end(&mut raw).ok()?;
            let xml = String::from_utf8_lossy(&raw);
            let mut text = String::with_capacity(xml.len() / 2);
            let mut in_tag = false;
            for c in xml.chars() {
                match c {
                    '<' => in_tag = true,
                    '>' => { in_tag = false; text.push(' '); }
                    _ if !in_tag => text.push(c),
                    _ => {}
                }
            }
            Some(fold(&text))
        }
        "pdf" => {
            // Sıkıştırılmamış PDF metni ve /Title gibi üst veriler için basit tarama.
            let mut buf = vec![0u8; 256 * 1024];
            let n = fs::File::open(path).ok()?.read(&mut buf).ok()?;
            Some(fold(&String::from_utf8_lossy(&buf[..n])))
        }
        _ => None,
    }
}

// ------------------------------------------------------------------ plan

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizeOptions {
    /// Fotoğraf/video/ekran görüntülerini yıla göre alt klasörlere ayır.
    pub split_by_year: bool,
    /// Bu süreden (sn) yeni değiştirilen dosyalara dokunma (indiriliyor/kullanımda olabilir).
    pub min_age_secs: u64,
}

impl Default for OrganizeOptions {
    fn default() -> Self {
        OrganizeOptions { split_by_year: true, min_age_secs: 120 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizeItem {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified: i64,
    pub category: String,
    pub category_label: String,
    /// Mutlak hedef klasör.
    pub dest_dir: String,
    /// Kökten göreli hedef klasör (arayüzde gruplamak için).
    pub dest_rel: String,
    pub confidence: f32,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkippedItem {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizePlan {
    pub root: String,
    pub scanned: usize,
    pub items: Vec<OrganizeItem>,
    pub skipped: Vec<SkippedItem>,
    pub total_bytes: u64,
}

fn app_data_dir() -> PathBuf {
    crate::appdirs::local_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn ledger_path() -> PathBuf {
    app_data_dir().join("organizer_history.json")
}

fn is_drive_root(p: &Path) -> bool {
    p.parent().is_none() || p.components().filter(|c| matches!(c, Component::Normal(_))).count() == 0
}

/// Kök klasör düzenlenebilir mi? (sürücü kökü, kritik sistem yolu ve uygulamanın kendi verisi yasak)
pub fn validate_root(root: &Path) -> Result<PathBuf, String> {
    if !root.is_dir() {
        return Err(t("Klasör bulunamadı.", "Folder not found."));
    }
    let canon = dunce_canonicalize(root).map_err(|e| e.to_string())?;
    if is_drive_root(&canon) || FilesystemSafety::is_critical_system_path(&canon) {
        return Err(t("Bu klasör sistem için kritik; düzenlenemez.", "This folder is critical for the system and cannot be organized."));
    }
    if let Ok(app) = dunce_canonicalize(app_data_dir()) {
        if canon.starts_with(&app) {
            return Err(t("Uygulamanın kendi veri klasörü düzenlenemez.", "The app's own data folder cannot be organized."));
        }
    }
    Ok(canon)
}

#[cfg(windows)]
fn is_hidden_or_system(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN: u32 = 0x2;
    const SYSTEM: u32 = 0x4;
    meta.file_attributes() & (HIDDEN | SYSTEM) != 0
}
#[cfg(not(windows))]
fn is_hidden_or_system(_meta: &fs::Metadata) -> bool {
    false
}

fn mtime_secs(meta: &fs::Metadata) -> i64 {
    meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn year_of(secs: i64) -> Option<i32> {
    use chrono::{Datelike, TimeZone};
    chrono::Utc.timestamp_opt(secs, 0).single().map(|d| d.year())
}

/// Düzenleme planı üretir. Hiçbir dosya taşınmaz.
pub fn build_plan(root: &Path, opts: &OrganizeOptions) -> Result<OrganizePlan, String> {
    let root_c = validate_root(root)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let mut plan = OrganizePlan { root: root_c.to_string_lossy().to_string(), scanned: 0, items: Vec::new(), skipped: Vec::new(), total_bytes: 0 };

    let entries = fs::read_dir(&root_c).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            continue; // alt klasörlere dokunulmaz
        }
        plan.scanned += 1;
        let name = entry.file_name().to_string_lossy().to_string();
        let shown = path.to_string_lossy().to_string();
        let mut skip = |reason: String| plan.skipped.push(SkippedItem { path: shown.clone(), reason });

        if ft.is_symlink() || FilesystemSafety::is_symlink_or_reparse_point(&path) {
            skip(t("Sembolik bağ", "Symbolic link"));
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            skip(t("Okunamadı", "Unreadable"));
            continue;
        };
        if is_hidden_or_system(&meta) {
            skip(t("Gizli/sistem dosyası", "Hidden/system file"));
            continue;
        }
        let ext = ext_of(&name);
        if let Some(why) = is_skippable_ext(&ext) {
            skip(t(why, match why {
                "Henüz inen/yarım dosya" => "Partial/in-progress download",
                "Kısayol" => "Shortcut",
                _ => "System/application file",
            }));
            continue;
        }
        let modified = mtime_secs(&meta);
        if opts.min_age_secs > 0 && now - modified < opts.min_age_secs as i64 {
            skip(t("Çok yeni değişmiş (kullanımda olabilir)", "Modified very recently (may be in use)"));
            continue;
        }
        let content = peek_text(&path, &ext);
        let Some(cls) = classify(&name, content.as_deref()) else {
            skip(t("Tür tanınmadı", "Unrecognized type"));
            continue;
        };
        let c = cat(cls.cat_id);
        let rel = dest_rel(c, year_of(modified), opts.split_by_year);
        let dest_dir = root_c.join(&rel);
        plan.total_bytes += meta.len();
        plan.items.push(OrganizeItem {
            path: shown,
            name,
            size: meta.len(),
            modified,
            category: c.id.to_string(),
            category_label: cat_label(c),
            dest_dir: dest_dir.to_string_lossy().to_string(),
            dest_rel: rel.to_string_lossy().to_string(),
            confidence: cls.confidence,
            reason: cls.reason,
        });
    }
    plan.items.sort_by(|a, b| a.dest_rel.cmp(&b.dest_rel).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(plan)
}

// ------------------------------------------------------------------ uygulama + defter

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MoveRequest {
    pub path: String,
    pub dest_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerMove {
    pub from: String,
    pub to: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Batch {
    pub id: String,
    pub ts: i64,
    pub root: String,
    pub moves: Vec<LedgerMove>,
    pub created_dirs: Vec<String>,
    pub undone: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSummary {
    pub id: String,
    pub ts: i64,
    pub root: String,
    pub count: usize,
    pub bytes: u64,
    pub undone: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApplyResult {
    pub batch_id: Option<String>,
    pub moved: usize,
    pub bytes: u64,
    pub skipped: Vec<SkippedItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoResult {
    pub restored: usize,
    pub skipped: Vec<SkippedItem>,
}

const MAX_BATCHES: usize = 30;

fn load_batches(ledger: &Path) -> Vec<Batch> {
    fs::read(ledger).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default()
}

fn save_batches(ledger: &Path, batches: &[Batch]) -> Result<(), String> {
    if let Some(dir) = ledger.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(batches).map_err(|e| e.to_string())?;
    let tmp = ledger.with_extension("tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, ledger).map_err(|e| e.to_string())
}

/// `dest_dir` kökten en fazla 3 seviye, yalnızca normal bileşenlerden (".." yok) oluşmalı.
fn safe_relative_dest(root_c: &Path, root_given: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    let rel = dest_dir
        .strip_prefix(root_c)
        .or_else(|_| dest_dir.strip_prefix(root_given))
        .map_err(|_| t("Hedef, seçilen klasörün dışında", "Destination is outside the selected folder"))?;
    let mut count = 0;
    for comp in rel.components() {
        match comp {
            Component::Normal(n) => {
                let s = n.to_string_lossy();
                if s.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\')) || s.trim().is_empty() || s.ends_with('.') || s.ends_with(' ') {
                    return Err(t("Hedef klasör adı geçersiz", "Invalid destination folder name"));
                }
                count += 1;
            }
            _ => return Err(t("Hedef yolu geçersiz", "Invalid destination path")),
        }
    }
    if count == 0 {
        return Err(t("Hedef, seçilen klasörün kendisi olamaz", "Destination cannot be the selected folder itself"));
    }
    if count > 3 {
        return Err(t("Hedef çok derin", "Destination is too deep"));
    }
    Ok(root_c.join(rel))
}

fn unique_target(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| name.to_string());
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for n in 1..1000 {
        let cand = dir.join(format!("{stem} ({n}){ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{stem} ({}){ext}", now_ms()))
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Seçilen taşımaları uygular ve deftere yazar. Her dosya yeniden doğrulanır.
pub fn apply_moves(root: &Path, moves: &[MoveRequest], ledger: &Path) -> Result<ApplyResult, String> {
    let root_c = validate_root(root)?;
    let mut result = ApplyResult { batch_id: None, moved: 0, bytes: 0, skipped: Vec::new() };
    let mut ledger_moves: Vec<LedgerMove> = Vec::new();
    let mut created: Vec<String> = Vec::new();

    for m in moves {
        let src = PathBuf::from(&m.path);
        let mut skip = |reason: String| result.skipped.push(SkippedItem { path: m.path.clone(), reason });
        let Ok(src_c) = dunce_canonicalize(&src) else {
            skip(t("Dosya artık yok", "File no longer exists"));
            continue;
        };
        if src_c.parent().map(|p| p.to_string_lossy().to_lowercase()) != Some(root_c.to_string_lossy().to_lowercase()) {
            skip(t("Dosya seçilen klasörün doğrudan içinde değil", "File is not directly inside the selected folder"));
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&src_c) else {
            skip(t("Dosya artık yok", "File no longer exists"));
            continue;
        };
        if !meta.is_file() || FilesystemSafety::is_symlink_or_reparse_point(&src_c) {
            skip(t("Normal dosya değil", "Not a regular file"));
            continue;
        }
        let dest_dir = match safe_relative_dest(&root_c, root, Path::new(&m.dest_dir)) {
            Ok(d) => d,
            Err(e) => {
                skip(e);
                continue;
            }
        };
        if dest_dir.exists() && !dest_dir.is_dir() {
            skip(t("Hedefte aynı adlı bir dosya var", "A file with the destination folder's name exists"));
            continue;
        }
        // Oluşturulacak (henüz olmayan) klasörleri defter için kaydet.
        let mut missing: Vec<PathBuf> = Vec::new();
        let mut cur = dest_dir.clone();
        while cur != root_c && !cur.exists() {
            missing.push(cur.clone());
            match cur.parent() {
                Some(p) => cur = p.to_path_buf(),
                None => break,
            }
        }
        if let Err(e) = fs::create_dir_all(&dest_dir) {
            skip(format!("{}: {e}", t("Klasör oluşturulamadı", "Could not create folder")));
            continue;
        }
        for d in missing.iter().rev() {
            let s = d.to_string_lossy().to_string();
            if !created.contains(&s) {
                created.push(s);
            }
        }
        let name = src_c.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let target = unique_target(&dest_dir, &name);
        match fs::rename(&src_c, &target) {
            Ok(()) => {
                result.moved += 1;
                result.bytes += meta.len();
                ledger_moves.push(LedgerMove { from: src_c.to_string_lossy().to_string(), to: target.to_string_lossy().to_string(), size: meta.len() });
            }
            Err(e) => skip(format!("{}: {e}", t("Taşınamadı (kullanımda olabilir)", "Could not move (may be in use)"))),
        }
    }

    if !ledger_moves.is_empty() {
        let id = now_ms().to_string();
        let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        let mut batches = load_batches(ledger);
        batches.push(Batch { id: id.clone(), ts, root: root_c.to_string_lossy().to_string(), moves: ledger_moves, created_dirs: created, undone: false });
        while batches.len() > MAX_BATCHES {
            batches.remove(0);
        }
        save_batches(ledger, &batches)?;
        result.batch_id = Some(id);
    }
    Ok(result)
}

pub fn list_batches(ledger: &Path) -> Vec<BatchSummary> {
    let mut v: Vec<BatchSummary> = load_batches(ledger)
        .into_iter()
        .map(|b| BatchSummary { id: b.id, ts: b.ts, root: b.root, count: b.moves.len(), bytes: b.moves.iter().map(|m| m.size).sum(), undone: b.undone })
        .collect();
    v.reverse();
    v
}

/// Bir düzenlemeyi geri alır: dosyalar özgün yerlerine döner; oluşturulan boş klasörler silinir.
pub fn undo_batch(batch_id: &str, ledger: &Path) -> Result<UndoResult, String> {
    let mut batches = load_batches(ledger);
    let Some(batch) = batches.iter_mut().find(|b| b.id == batch_id) else {
        return Err(t("Düzenleme kaydı bulunamadı.", "Organize record not found."));
    };
    if batch.undone {
        return Err(t("Bu düzenleme zaten geri alınmış.", "This organize run was already undone."));
    }
    let mut result = UndoResult { restored: 0, skipped: Vec::new() };
    for m in batch.moves.iter().rev() {
        let to = PathBuf::from(&m.to);
        let from = PathBuf::from(&m.from);
        let mut skip = |reason: String| result.skipped.push(SkippedItem { path: m.to.clone(), reason });
        if !to.is_file() {
            skip(t("Dosya taşındığı yerde artık yok", "File is no longer where it was moved"));
            continue;
        }
        let Some(dir) = from.parent() else { continue };
        if let Err(e) = fs::create_dir_all(dir) {
            skip(format!("{e}"));
            continue;
        }
        let name = from.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        // Özgün yer o arada dolduysa üzerine yazma; yeni ad ver.
        let target = if from.exists() { unique_target(dir, &name) } else { from.clone() };
        match fs::rename(&to, &target) {
            Ok(()) => result.restored += 1,
            Err(e) => skip(format!("{e}")),
        }
    }
    for d in batch.created_dirs.iter().rev() {
        let _ = fs::remove_dir(d); // yalnız boşsa silinir
    }
    batch.undone = true;
    save_batches(ledger, &batches)?;
    Ok(result)
}

// ------------------------------------------------------------------ "Bu klasör ne için?"

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TypeShare {
    pub category: String,
    pub label: String,
    pub count: usize,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderInsight {
    pub path: String,
    pub name: String,
    pub total_files: usize,
    pub total_bytes: u64,
    pub oldest: i64,
    pub newest: i64,
    pub top_types: Vec<TypeShare>,
    /// project | game | app | backup | photos | videos | music | documents | archives | code | mixed | empty
    pub kind: String,
    pub kind_label: String,
    pub explanation: String,
    pub truncated: bool,
}

const PROJECT_MARKERS: &[&str] = &[".git", "package.json", "Cargo.toml", "pom.xml", "build.gradle", "pyproject.toml", "requirements.txt", "go.mod", "composer.json", "CMakeLists.txt", "Makefile"];

/// Bir klasörü örnekleyip ne için kullanıldığını tahmin eder (hiçbir şey değiştirmez).
pub fn describe_folder(path: &Path, max_entries: usize) -> Result<FolderInsight, String> {
    if !path.is_dir() {
        return Err(t("Klasör bulunamadı.", "Folder not found."));
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string_lossy().to_string());
    let lower_path = path.to_string_lossy().to_lowercase();
    let mut total_files = 0usize;
    let mut total_bytes = 0u64;
    let (mut oldest, mut newest) = (i64::MAX, 0i64);
    let mut by_cat: HashMap<&'static str, (usize, u64)> = HashMap::new();
    let (mut exe, mut dll, mut seen) = (0usize, 0usize, 0usize);
    let mut project_marker: Option<&str> = None;
    let mut truncated = false;
    for marker in PROJECT_MARKERS {
        if path.join(marker).exists() {
            project_marker = Some(marker);
            break;
        }
    }
    for entry in walkdir::WalkDir::new(path).max_depth(4).follow_links(false).into_iter().flatten() {
        seen += 1;
        if seen > max_entries {
            truncated = true;
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        total_files += 1;
        total_bytes += meta.len();
        let m = mtime_secs(&meta);
        if m > 0 {
            oldest = oldest.min(m);
            newest = newest.max(m);
        }
        let fname = entry.file_name().to_string_lossy().to_string();
        let ext = ext_of(&fname);
        match ext.as_str() {
            "exe" => exe += 1,
            "dll" => dll += 1,
            _ => {}
        }
        let id = classify(&fname, None).map(|c| c.cat_id).unwrap_or("other");
        let e = by_cat.entry(id).or_insert((0, 0));
        e.0 += 1;
        e.1 += meta.len();
    }
    if oldest == i64::MAX {
        oldest = 0;
    }
    let mut top: Vec<TypeShare> = by_cat
        .iter()
        .map(|(id, (count, bytes))| TypeShare {
            category: id.to_string(),
            label: if *id == "other" { t("Diğer", "Other") } else { cat_label(cat(id)) },
            count: *count,
            bytes: *bytes,
        })
        .collect();
    top.sort_by(|a, b| b.count.cmp(&a.count));
    top.truncate(4);

    let share = |ids: &[&str]| -> f32 {
        if total_files == 0 { return 0.0; }
        by_cat.iter().filter(|(id, _)| ids.contains(id)).map(|(_, (c, _))| *c).sum::<usize>() as f32 / total_files as f32
    };
    let backup_name = ["backup", "yedek", "bak", "old", "eski", "arsiv", "archive"].iter().any(|k| fold(&name).contains(k));

    let (kind, label, explanation) = if total_files == 0 {
        ("empty", t("Boş", "Empty"), t("İçinde dosya yok.", "No files inside."))
    } else if let Some(m) = project_marker {
        ("project", t("Yazılım projesi", "Software project"),
         t(&format!("“{m}” bulundu; bir yazılım projesi. node_modules, target, bin/obj gibi alt klasörler yeniden üretilebilir, kaynak koduna dokunulmamalı."),
           &format!("Found “{m}”; this is a software project. Subfolders like node_modules, target, bin/obj can be regenerated; don't touch the source.")))
    } else if lower_path.contains("steamapps") || lower_path.contains("epic games") || lower_path.contains("riot games") || lower_path.contains("\\games\\") {
        ("game", t("Oyun klasörü", "Game folder"), t("Bir oyun kütüphanesi/oyun dosyaları. Elle dosya silmek oyunu bozabilir; kaldırma işlemini oyun istemcisinden yapın.", "A game library or game files. Deleting files by hand can break the game; uninstall from the game client."))
    } else if exe >= 1 && dll >= 3 {
        ("app", t("Kurulu uygulama", "Installed application"), t(&format!("{exe} çalıştırılabilir ve {dll} DLL içeriyor; kurulu bir uygulama. “Uygulama Kaldır” sayfasından kaldırın."), &format!("Contains {exe} executables and {dll} DLLs; an installed app. Remove it from the Uninstall page.")))
    } else if backup_name {
        ("backup", t("Yedek/eski kayıtlar", "Backups / old records"), t("Adı yedek/arşiv çağrışımı yapıyor. Silmeden önce içeriğin başka yerde olduğundan emin olun.", "The name suggests backups/archives. Make sure the content exists elsewhere before deleting."))
    } else if share(&["photo", "screenshot", "wa_image", "image"]) >= 0.6 {
        ("photos", t("Fotoğraf/görsel arşivi", "Photo/image archive"), t("Çoğunlukla görsel dosyalar. Yinelenen/benzer görselleri bulmak için “Yinelenenler”i kullanın.", "Mostly image files. Use Duplicates to find repeated or similar images."))
    } else if share(&["video", "screenrec", "wa_video"]) >= 0.5 {
        ("videos", t("Video arşivi", "Video archive"), t("Çoğunlukla video; disk alanının büyük kısmını kaplar. Büyük Dosyalar sayfasında boyuta göre bakın.", "Mostly video; takes a large part of the disk. See Large Files, sorted by size."))
    } else if share(&["music", "voice"]) >= 0.6 {
        ("music", t("Müzik/ses koleksiyonu", "Music/audio collection"), t("Çoğunlukla ses dosyaları.", "Mostly audio files."))
    } else if share(&["invoice", "contract", "official", "cv", "school", "pdf", "writing", "sheet", "slides"]) >= 0.6 {
        ("documents", t("Belge klasörü", "Documents folder"), t("Çoğunlukla belgeler. Akıllı Düzenleyici ile konularına göre ayırabilirsiniz.", "Mostly documents. Smart Organizer can sort them by topic."))
    } else if share(&["archive", "diskimage", "installer"]) >= 0.6 {
        ("archives", t("İndirilmiş arşiv/kurulum", "Downloaded archives/installers"), t("Çoğunlukla arşiv ve kurulum dosyaları; kurulumu bitmiş olanlar güvenle silinebilir.", "Mostly archives and installers; those already installed can be removed safely."))
    } else if share(&["code"]) >= 0.6 {
        ("code", t("Kod/veri klasörü", "Code/data folder"), t("Çoğunlukla kod ve veri dosyaları.", "Mostly code and data files."))
    } else {
        ("mixed", t("Karışık içerik", "Mixed content"), t("Birden çok türde dosya içeriyor. Akıllı Düzenleyici ile türlerine göre ayrılabilir.", "Contains several file types. Smart Organizer can sort them by type."))
    };

    Ok(FolderInsight {
        path: path.to_string_lossy().to_string(),
        name,
        total_files,
        total_bytes,
        oldest,
        newest,
        top_types: top,
        kind: kind.to_string(),
        kind_label: label,
        explanation,
        truncated,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderReport {
    pub root: FolderInsight,
    pub children: Vec<FolderInsight>,
}

/// Klasörün kendisini ve (en çok 40) doğrudan alt klasörünü açıklar.
pub fn describe_folder_tree(path: &Path) -> Result<FolderReport, String> {
    let root = describe_folder(path, 6000)?;
    let mut dirs: Vec<PathBuf> = fs::read_dir(path)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| !FilesystemSafety::is_symlink_or_reparse_point(p))
        .collect();
    dirs.sort();
    dirs.truncate(40);
    let children = dirs.iter().filter_map(|d| describe_folder(d, 3000).ok()).collect();
    Ok(FolderReport { root, children })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DefaultFolder {
    pub id: String,
    pub label: String,
    pub path: String,
    pub loose_files: usize,
}

/// Kullanıcı klasörlerini (İndirilenler, Masaüstü, Belgeler…) ve içlerindeki dağınık dosya sayısını döndürür.
pub fn default_folders() -> Vec<DefaultFolder> {
    let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) else { return Vec::new() };
    let wanted: [(&str, &str, &str, &str); 6] = [
        ("downloads", "Downloads", "İndirilenler", "Downloads"),
        ("desktop", "Desktop", "Masaüstü", "Desktop"),
        ("documents", "Documents", "Belgeler", "Documents"),
        ("pictures", "Pictures", "Resimler", "Pictures"),
        ("videos", "Videos", "Videolar", "Videos"),
        ("music", "Music", "Müzik", "Music"),
    ];
    wanted
        .iter()
        .filter_map(|(id, dir, tr, en)| {
            let p = home.join(dir);
            if !p.is_dir() {
                return None;
            }
            let loose = fs::read_dir(&p).map(|rd| rd.flatten().filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false)).count()).unwrap_or(0);
            Some(DefaultFolder { id: id.to_string(), label: t(tr, en), path: p.to_string_lossy().to_string(), loose_files: loose })
        })
        .collect()
}

// ------------------------------------------------------------------ Tauri komutları

#[tauri::command]
pub async fn organizer_default_folders() -> Vec<DefaultFolder> {
    tauri::async_runtime::spawn_blocking(default_folders).await.unwrap_or_default()
}

#[tauri::command]
pub async fn organizer_plan(root: String, split_by_year: bool) -> Result<OrganizePlan, String> {
    tauri::async_runtime::spawn_blocking(move || build_plan(Path::new(&root), &OrganizeOptions { split_by_year, ..OrganizeOptions::default() }))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn organizer_apply(root: String, moves: Vec<MoveRequest>) -> Result<ApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || apply_moves(Path::new(&root), &moves, &ledger_path()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn organizer_history() -> Vec<BatchSummary> {
    tauri::async_runtime::spawn_blocking(|| list_batches(&ledger_path())).await.unwrap_or_default()
}

#[tauri::command]
pub async fn organizer_undo(batch_id: String) -> Result<UndoResult, String> {
    tauri::async_runtime::spawn_blocking(move || undo_batch(&batch_id, &ledger_path()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn organizer_describe(path: String) -> Result<FolderReport, String> {
    tauri::async_runtime::spawn_blocking(move || describe_folder_tree(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------------ testler

#[cfg(test)]
mod tests {
    use super::*;

    fn id(name: &str) -> Option<&'static str> {
        classify(name, None).map(|c| c.cat_id)
    }

    #[test]
    fn classifies_by_name_keywords_with_turkish_folding() {
        assert_eq!(id("Elektrik_Faturası_Mart.pdf"), Some("invoice"));
        assert_eq!(id("kira sözleşmesi 2024.pdf"), Some("contract"));
        assert_eq!(id("Özgeçmiş_Ahmet.docx"), Some("cv"));
        assert_eq!(id("CV 2024.pdf"), Some("cv"));
        assert_eq!(id("ödev3.docx"), Some("school"));
        assert_eq!(id("nüfus cüzdanı kimlik.jpg"), Some("official"));
    }

    #[test]
    fn classifies_media_patterns() {
        assert_eq!(id("IMG_20240101_123456.jpg"), Some("photo"));
        assert_eq!(id("20240101_123456.jpg"), Some("photo"));
        assert_eq!(id("Screenshot 2024-01-01 120000.png"), Some("screenshot"));
        assert_eq!(id("Ekran görüntüsü 2024-01-01.png"), Some("screenshot"));
        assert_eq!(id("WhatsApp Image 2024-01-01 at 12.00.00.jpeg"), Some("wa_image"));
        assert_eq!(id("WhatsApp Video 2024-01-01.mp4"), Some("wa_video"));
        assert_eq!(id("Screen Recording 2024.mp4"), Some("screenrec"));
        assert_eq!(id("tatil.mp4"), Some("video"));
        assert_eq!(id("sarki.flac"), Some("music"));
    }

    #[test]
    fn classifies_by_extension_and_skips_unknown() {
        assert_eq!(id("setup.exe"), Some("installer"));
        assert_eq!(id("kurulum.iso"), Some("diskimage"));
        assert_eq!(id("paket.zip"), Some("archive"));
        assert_eq!(id("tablo.xlsx"), Some("sheet"));
        assert_eq!(id("sunum.pptx"), Some("slides"));
        assert_eq!(id("rapor.pdf"), Some("pdf"));
        assert_eq!(id("bilinmeyen.xyz123"), None);
        assert!(classify("x.exe", None).unwrap().confidence < 0.7, "adsız exe düşük güvenli olmalı");
    }

    #[test]
    fn content_hints_upgrade_generic_documents() {
        let text = fold("Sayın müşteri, fatura tarihi ... fatura tutarı ... ödeme vadesi ... makbuz");
        let c = classify("scan0001.pdf", Some(&text)).unwrap();
        assert_eq!(c.cat_id, "invoice");
        assert!(c.confidence < 0.9, "içerik tabanlı güven, ad tabanlıdan düşük olmalı");
        assert_eq!(classify("scan0001.pdf", Some("merhaba dunya")).unwrap().cat_id, "pdf");
    }

    fn make(dir: &Path, name: &str, bytes: usize) {
        fs::write(dir.join(name), vec![b'x'; bytes]).unwrap();
    }

    fn opts() -> OrganizeOptions {
        OrganizeOptions { split_by_year: true, min_age_secs: 0 }
    }

    #[test]
    fn plan_only_touches_loose_files_and_skips_noise() {
        let tmp = tempfile::tempdir().unwrap();
        let r = tmp.path();
        make(r, "Fatura_Ocak.pdf", 10);
        make(r, "film.mp4", 10);
        make(r, "yarim.crdownload", 10);
        make(r, "kisayol.lnk", 10);
        make(r, "garip.xyz123", 10);
        fs::create_dir_all(r.join("Projem")).unwrap();
        make(&r.join("Projem"), "notlar.txt", 5);
        let plan = build_plan(r, &opts()).unwrap();
        let names: Vec<_> = plan.items.iter().map(|i| i.name.as_str()).collect();
        assert!(names.contains(&"Fatura_Ocak.pdf") && names.contains(&"film.mp4"));
        assert!(!names.contains(&"notlar.txt"), "alt klasör dosyasına dokunulmamalı");
        assert_eq!(plan.skipped.len(), 3, "{:?}", plan.skipped);
        assert!(plan.items.iter().any(|i| i.dest_rel.contains("Faturalar") || i.dest_rel.contains("Invoices")));
    }

    #[test]
    fn plan_refuses_critical_roots() {
        assert!(build_plan(Path::new("C:\\Windows"), &opts()).is_err());
        assert!(build_plan(Path::new("C:\\"), &opts()).is_err());
        assert!(build_plan(Path::new("C:\\yok_boyle_klasor_12345"), &opts()).is_err());
    }

    #[test]
    fn apply_then_undo_roundtrip_restores_everything() {
        let tmp = tempfile::tempdir().unwrap();
        let r = tmp.path();
        let ledger = r.join("ledger").join("h.json");
        make(r, "Fatura_Ocak.pdf", 11);
        make(r, "film.mp4", 22);
        let plan = build_plan(r, &opts()).unwrap();
        let moves: Vec<MoveRequest> = plan.items.iter().map(|i| MoveRequest { path: i.path.clone(), dest_dir: i.dest_dir.clone() }).collect();
        let res = apply_moves(r, &moves, &ledger).unwrap();
        assert_eq!(res.moved, 2);
        assert!(res.skipped.is_empty(), "{:?}", res.skipped);
        assert!(!r.join("Fatura_Ocak.pdf").exists() && !r.join("film.mp4").exists());
        let moved_pdf = plan.items.iter().find(|i| i.name == "Fatura_Ocak.pdf").unwrap();
        assert!(Path::new(&moved_pdf.dest_dir).join("Fatura_Ocak.pdf").exists());

        let hist = list_batches(&ledger);
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].count, 2);
        assert_eq!(hist[0].bytes, 33);

        let undo = undo_batch(res.batch_id.as_ref().unwrap(), &ledger).unwrap();
        assert_eq!(undo.restored, 2);
        assert!(r.join("Fatura_Ocak.pdf").exists() && r.join("film.mp4").exists());
        assert_eq!(fs::read(r.join("film.mp4")).unwrap().len(), 22);
        // oluşturulan boş klasörler temizlendi
        let leftover: Vec<_> = fs::read_dir(r).unwrap().flatten().filter(|e| e.path().is_dir() && e.file_name() != "ledger").collect();
        assert!(leftover.is_empty(), "{:?}", leftover.iter().map(|e| e.path()).collect::<Vec<_>>());
        assert!(undo_batch(res.batch_id.as_ref().unwrap(), &ledger).is_err(), "iki kez geri alınamaz");
    }

    #[test]
    fn apply_never_overwrites_existing_files() {
        let tmp = tempfile::tempdir().unwrap();
        let r = tmp.path();
        let ledger = r.join("h.json");
        make(r, "film.mp4", 5);
        let plan = build_plan(r, &opts()).unwrap();
        let dest = PathBuf::from(&plan.items[0].dest_dir);
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join("film.mp4"), b"ORIJINAL").unwrap();
        let moves = vec![MoveRequest { path: plan.items[0].path.clone(), dest_dir: plan.items[0].dest_dir.clone() }];
        let res = apply_moves(r, &moves, &ledger).unwrap();
        assert_eq!(res.moved, 1);
        assert_eq!(fs::read(dest.join("film.mp4")).unwrap(), b"ORIJINAL");
        assert!(dest.join("film (1).mp4").exists());
    }

    #[test]
    fn apply_rejects_unsafe_requests() {
        let tmp = tempfile::tempdir().unwrap();
        let r = tmp.path().join("kok");
        fs::create_dir_all(&r).unwrap();
        let outside = tmp.path().join("disarda");
        fs::create_dir_all(&outside).unwrap();
        make(&r, "a.mp4", 1);
        make(&outside, "b.mp4", 1);
        let ledger = tmp.path().join("h.json");
        let a = r.join("a.mp4").to_string_lossy().to_string();
        let moves = vec![
            MoveRequest { path: a.clone(), dest_dir: outside.to_string_lossy().to_string() },
            MoveRequest { path: a.clone(), dest_dir: r.join("..").join("disarda").to_string_lossy().to_string() },
            MoveRequest { path: a.clone(), dest_dir: r.to_string_lossy().to_string() },
            MoveRequest { path: a.clone(), dest_dir: r.join("x").join("y").join("z").join("w").to_string_lossy().to_string() },
            MoveRequest { path: a.clone(), dest_dir: r.join("ge:ç|ersiz").to_string_lossy().to_string() },
            MoveRequest { path: outside.join("b.mp4").to_string_lossy().to_string(), dest_dir: r.join("Videolar").to_string_lossy().to_string() },
        ];
        let res = apply_moves(&r, &moves, &ledger).unwrap();
        assert_eq!(res.moved, 0, "{:?}", res.skipped);
        assert_eq!(res.skipped.len(), 6);
        assert!(r.join("a.mp4").exists() && outside.join("b.mp4").exists());
        assert!(res.batch_id.is_none() && !ledger.exists());
    }

    #[test]
    fn undo_does_not_clobber_a_file_that_took_the_original_spot() {
        let tmp = tempfile::tempdir().unwrap();
        let r = tmp.path();
        let ledger = r.join("h.json");
        make(r, "film.mp4", 5);
        let plan = build_plan(r, &opts()).unwrap();
        let moves = vec![MoveRequest { path: plan.items[0].path.clone(), dest_dir: plan.items[0].dest_dir.clone() }];
        let res = apply_moves(r, &moves, &ledger).unwrap();
        fs::write(r.join("film.mp4"), b"YENI").unwrap(); // özgün yere başka dosya geldi
        let undo = undo_batch(res.batch_id.as_ref().unwrap(), &ledger).unwrap();
        assert_eq!(undo.restored, 1);
        assert_eq!(fs::read(r.join("film.mp4")).unwrap(), b"YENI");
        assert!(r.join("film (1).mp4").exists());
    }

    #[test]
    fn describes_folder_purpose() {
        let tmp = tempfile::tempdir().unwrap();
        let proj = tmp.path().join("proje");
        fs::create_dir_all(proj.join("src")).unwrap();
        fs::write(proj.join("package.json"), "{}").unwrap();
        fs::write(proj.join("src").join("a.ts"), "x").unwrap();
        assert_eq!(describe_folder(&proj, 1000).unwrap().kind, "project");

        let photos = tmp.path().join("resimler");
        fs::create_dir_all(&photos).unwrap();
        for i in 0..6 {
            fs::write(photos.join(format!("IMG_{i}.jpg")), "x").unwrap();
        }
        assert_eq!(describe_folder(&photos, 1000).unwrap().kind, "photos");

        let empty = tmp.path().join("bos");
        fs::create_dir_all(&empty).unwrap();
        assert_eq!(describe_folder(&empty, 1000).unwrap().kind, "empty");
    }
}
