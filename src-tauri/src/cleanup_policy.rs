use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

use crate::filesystem_safety::FilesystemSafety;
use crate::models::{CleanupCandidate, CleanupSummary, QuarantineRequest, RiskLevel};

/// Declarative description of one cleanup candidate. The SAME spec drives both
/// the analysis (size estimate) and the actual cleanup (file collection), so
/// what the user is shown is exactly what gets quarantined.
struct CandidateSpec {
    id: &'static str,
    name_tr: &'static str,
    name_en: &'static str,
    dir: PathBuf,
    /// `None` = unlimited depth.
    max_depth: Option<usize>,
    /// Only files at least this old (by last-modified time) are included.
    min_age_secs: Option<u64>,
    risk_level: RiskLevel,
    category_tr: &'static str,
    category_en: &'static str,
    description_tr: fn(usize) -> String,
    description_en: fn(usize) -> String,
    potential_impact_tr: &'static str,
    potential_impact_en: &'static str,
    is_selected_by_default: bool,
}

pub struct CleanupPolicy;

impl CleanupPolicy {
    fn candidate_specs() -> Vec<CandidateSpec> {
        let local_appdata = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
        let user_profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
        let mut specs = Vec::new();

        // 1. LOW RISK: User Temp Files (Temp files older than 24 hours)
        specs.push(CandidateSpec {
            id: "user_temp",
            name_tr: "Kullanıcı Geçici Dosyaları (Temp)",
            name_en: "User Temp Files",
            dir: std::env::temp_dir(),
            max_depth: Some(3),
            min_age_secs: Some(24 * 3600),
            risk_level: RiskLevel::Low,
            category_tr: "Geçici Dosyalar",
            category_en: "Temporary Files",
            description_tr: |n| {
                format!(
                    "Uygulamaların ve yükleyicilerin geride bıraktığı 24 saatten eski {} adet geçici dosya.",
                    n
                )
            },
            description_en: |n| {
                format!(
                    "{} temporary file(s) older than 24 hours left by applications and installers.",
                    n
                )
            },
            potential_impact_tr: "Sıfır etki. Aktif kullanımda olan dosyalar korunur, sadece eski kalıntılar temizlenir.",
            potential_impact_en: "Zero impact. Files in active use are kept; only old leftovers are cleaned.",
            is_selected_by_default: true,
        });

        if let Some(ref lad) = local_appdata {
            // 2. LOW RISK: Unaddressed crash reports (crash dumps)
            specs.push(CandidateSpec {
                id: "crash_dumps",
                name_tr: "Uygulama Çökme Dökümleri (.dmp)",
                name_en: "App Crash Dumps (.dmp)",
                dir: lad.join("CrashDumps"),
                max_depth: None,
                min_age_secs: None,
                risk_level: RiskLevel::Low,
                category_tr: "Hata Raporları",
                category_en: "Crash Reports",
                description_tr: |_| "Daha önce çöken programların hata ayıklama için oluşturduğu bellek dökümleri.".to_string(),
                description_en: |_| "Memory dumps created by crashed programs for debugging.".to_string(),
                potential_impact_tr: "Sıfır etki. Geliştirici hata ayıklaması yapmıyorsanız tamamen gereksizdir.",
                potential_impact_en: "Zero impact. Completely unnecessary unless you are debugging.",
                is_selected_by_default: true,
            });

            // 3. LOW RISK: DirectX shader cache
            specs.push(CandidateSpec {
                id: "d3d_cache",
                name_tr: "DirectX Shader Önbelleği",
                name_en: "DirectX Shader Cache",
                dir: lad.join("D3DSCache"),
                max_depth: None,
                min_age_secs: None,
                risk_level: RiskLevel::Low,
                category_tr: "Grafik Önbelleği",
                category_en: "Graphics Cache",
                description_tr: |_| "Oyunlar ve grafik uygulamaları tarafından derlenen geçici gölgelendirici önbellekleri.".to_string(),
                description_en: |_| "Temporary shader caches compiled by games and graphics applications.".to_string(),
                potential_impact_tr: "Düşük etki. Oyunlar gerektiğinde gölgelendiricileri otomatik olarak yeniden derler.",
                potential_impact_en: "Low impact. Games recompile shaders automatically when needed.",
                is_selected_by_default: true,
            });

            // Windows Explorer thumbnail cache
            specs.push(CandidateSpec {
                id: "thumbnail_cache",
                name_tr: "Windows Küçük Resim (Thumbnail) Önbelleği",
                name_en: "Windows Thumbnail Cache",
                dir: lad.join("Microsoft").join("Windows").join("Explorer"),
                max_depth: Some(1),
                min_age_secs: None,
                risk_level: RiskLevel::Low,
                category_tr: "Sistem Önbelleği",
                category_en: "System Cache",
                description_tr: |_| "Explorer küçük resim veritabanı dosyaları (yeniden oluşturulur).".to_string(),
                description_en: |_| "Explorer thumbnail database files (rebuilt on demand).".to_string(),
                potential_impact_tr: "Düşük etki. Klasörlerde küçük resimler ilk açılışta yeniden üretilir.",
                potential_impact_en: "Low impact. Thumbnails in folders are regenerated on first open.",
                is_selected_by_default: true,
            });

            // 4. MEDIUM RISK: Google Chrome web cache
            specs.push(CandidateSpec {
                id: "chrome_cache",
                name_tr: "Google Chrome Web Önbelleği",
                name_en: "Google Chrome Web Cache",
                dir: lad.join("Google").join("Chrome").join("User Data").join("Default").join("Cache"),
                max_depth: None,
                min_age_secs: None,
                risk_level: RiskLevel::Medium,
                category_tr: "Tarayıcı Önbelleği",
                category_en: "Browser Cache",
                description_tr: |_| "Ziyaret edilen web sayfalarındaki resim ve stil dosyalarının önbelleği.".to_string(),
                description_en: |_| "Cache of images and style files from visited web pages.".to_string(),
                potential_impact_tr: "Şifreler, yer imleri veya açık sekmeler SİLİNMEZ. Sayfalar ilk açılışta verileri internetten tekrar indirir.",
                potential_impact_en: "Passwords, bookmarks or open tabs are NOT deleted. Pages re-download data from the internet on first open.",
                is_selected_by_default: false,
            });

            // 5. MEDIUM RISK: Microsoft Edge web cache
            specs.push(CandidateSpec {
                id: "edge_cache",
                name_tr: "Microsoft Edge Web Önbelleği",
                name_en: "Microsoft Edge Web Cache",
                dir: lad.join("Microsoft").join("Edge").join("User Data").join("Default").join("Cache"),
                max_depth: None,
                min_age_secs: None,
                risk_level: RiskLevel::Medium,
                category_tr: "Tarayıcı Önbelleği",
                category_en: "Browser Cache",
                description_tr: |_| "Microsoft Edge tarayıcısının indirdiği web içerik önbelleği.".to_string(),
                description_en: |_| "Web content cache downloaded by the Microsoft Edge browser.".to_string(),
                potential_impact_tr: "Şifreler ve oturumlar korunur. Sayfalar ilk ziyarette biraz daha yavaş açılabilir.",
                potential_impact_en: "Passwords and sessions are kept. Pages may open a bit slower on first visit.",
                is_selected_by_default: false,
            });

            specs.push(CandidateSpec {
                id: "chrome_code_cache",
                name_tr: "Google Chrome Kod/GPU Önbelleği",
                name_en: "Google Chrome Code/GPU Cache",
                dir: lad.join("Google").join("Chrome").join("User Data").join("Default").join("Code Cache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Low, category_tr: "Tarayıcı Önbelleği", category_en: "Browser Cache",
                description_tr: |_| "Chrome'un derlenmiş kod ve GPU önbellekleri (yeniden oluşturulabilir).".to_string(),
                description_en: |_| "Chrome's compiled code and GPU caches (rebuilt on demand).".to_string(),
                potential_impact_tr: "Düşük etki. Tarayıcı kapalıyken temizlemek önerilir; önbellek yeniden oluşur.",
                potential_impact_en: "Low impact. Clean with the browser closed; the cache is rebuilt.",
                is_selected_by_default: true,
            });
            specs.push(CandidateSpec {
                id: "chrome_gpu_cache",
                name_tr: "Google Chrome GPU Önbelleği",
                name_en: "Google Chrome GPU Cache",
                dir: lad.join("Google").join("Chrome").join("User Data").join("Default").join("GPUCache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Low, category_tr: "Tarayıcı Önbelleği", category_en: "Browser Cache",
                description_tr: |_| "Chrome GPU shader/texture önbelleği.".to_string(),
                description_en: |_| "Chrome GPU shader/texture cache.".to_string(),
                potential_impact_tr: "Düşük etki. Yeniden oluşturulur.",
                potential_impact_en: "Low impact. Rebuilt on demand.",
                is_selected_by_default: true,
            });
            specs.push(CandidateSpec {
                id: "edge_code_cache",
                name_tr: "Microsoft Edge Kod/GPU Önbelleği",
                name_en: "Microsoft Edge Code/GPU Cache",
                dir: lad.join("Microsoft").join("Edge").join("User Data").join("Default").join("Code Cache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Low, category_tr: "Tarayıcı Önbelleği", category_en: "Browser Cache",
                description_tr: |_| "Edge derlenmiş kod ve GPU önbellekleri.".to_string(),
                description_en: |_| "Edge's compiled code and GPU caches.".to_string(),
                potential_impact_tr: "Düşük etki. Yeniden oluşturulur.",
                potential_impact_en: "Low impact. Rebuilt on demand.",
                is_selected_by_default: true,
            });
            specs.push(CandidateSpec {
                id: "edge_gpu_cache",
                name_tr: "Microsoft Edge GPU Önbelleği",
                name_en: "Microsoft Edge GPU Cache",
                dir: lad.join("Microsoft").join("Edge").join("User Data").join("Default").join("GPUCache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Low, category_tr: "Tarayıcı Önbelleği", category_en: "Browser Cache",
                description_tr: |_| "Edge GPU önbelleği.".to_string(),
                description_en: |_| "Edge GPU cache.".to_string(),
                potential_impact_tr: "Düşük etki. Yeniden oluşturulur.",
                potential_impact_en: "Low impact. Rebuilt on demand.",
                is_selected_by_default: true,
            });
            specs.push(CandidateSpec {
                id: "brave_cache",
                name_tr: "Brave Web Önbelleği",
                name_en: "Brave Web Cache",
                dir: lad.join("BraveSoftware").join("Brave-Browser").join("User Data").join("Default").join("Cache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Medium, category_tr: "Tarayıcı Önbelleği", category_en: "Browser Cache",
                description_tr: |_| "Brave tarayıcısı web içerik önbelleği.".to_string(),
                description_en: |_| "Brave browser web content cache.".to_string(),
                potential_impact_tr: "Oturum/şifreler korunur; sayfalar ilk açılışta tekrar indirilebilir.",
                potential_impact_en: "Sessions/passwords are kept; pages can re-download on first open.",
                is_selected_by_default: false,
            });
            specs.push(CandidateSpec {
                id: "opera_cache",
                name_tr: "Opera Web Önbelleği",
                name_en: "Opera Web Cache",
                dir: lad.join("Opera Software").join("Opera Stable").join("Cache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Medium, category_tr: "Tarayıcı Önbelleği", category_en: "Browser Cache",
                description_tr: |_| "Opera tarayıcısı önbelleği.".to_string(),
                description_en: |_| "Opera browser cache.".to_string(),
                potential_impact_tr: "Oturum verileri korunur; önbellek yeniden oluşur.",
                potential_impact_en: "Session data is kept; the cache is rebuilt.",
                is_selected_by_default: false,
            });

            // (Firefox's profile layout is complex; broad cache scan is skipped for safety — manual review recommended.)
        }

        // 6. MEDIUM RISK: Developer package caches (NPM)
        if let Some(ref apd) = appdata {
            specs.push(CandidateSpec {
                id: "npm_cache",
                name_tr: "NPM Paket Yöneticisi Önbelleği",
                name_en: "NPM Package Manager Cache",
                dir: apd.join("npm-cache"),
                max_depth: None,
                min_age_secs: None,
                risk_level: RiskLevel::Medium,
                category_tr: "Geliştirici Önbelleği",
                category_en: "Developer Cache",
                description_tr: |_| "Node.js paketlerinin yerel indirme kopyaları.".to_string(),
                description_en: |_| "Local download copies of Node.js packages.".to_string(),
                potential_impact_tr: "Mevcut projelerinizi bozmaz. Yeni paket kurulumlarında paketler npm registry'den tekrar indirilir.",
                potential_impact_en: "Does not break your projects. On the next install, packages are re-downloaded from the npm registry.",
                is_selected_by_default: false,
            });

            specs.push(CandidateSpec {
                id: "discord_cache",
                name_tr: "Discord Önbelleği",
                name_en: "Discord Cache",
                dir: apd.join("discord").join("Cache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Low, category_tr: "Uygulama Önbelleği", category_en: "App Cache",
                description_tr: |_| "Discord istemci önbelleği (medya/kod cache).".to_string(),
                description_en: |_| "Discord client cache (media/code cache).".to_string(),
                potential_impact_tr: "Düşük etki. Discord kapalıyken temizleyin; içerik yeniden önbelleğe alınır.",
                potential_impact_en: "Low impact. Clean with Discord closed; content is re-cached.",
                is_selected_by_default: true,
            });
            specs.push(CandidateSpec {
                id: "discord_gpu_cache",
                name_tr: "Discord GPU Önbelleği",
                name_en: "Discord GPU Cache",
                dir: apd.join("discord").join("GPUCache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Low, category_tr: "Uygulama Önbelleği", category_en: "App Cache",
                description_tr: |_| "Discord GPU önbelleği.".to_string(),
                description_en: |_| "Discord GPU cache.".to_string(),
                potential_impact_tr: "Düşük etki. Yeniden oluşturulur.",
                potential_impact_en: "Low impact. Rebuilt on demand.",
                is_selected_by_default: true,
            });
            specs.push(CandidateSpec {
                id: "teams_cache",
                name_tr: "Microsoft Teams Önbelleği",
                name_en: "Microsoft Teams Cache",
                dir: apd.join("Microsoft").join("Teams").join("Cache"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Medium, category_tr: "Uygulama Önbelleği", category_en: "App Cache",
                description_tr: |_| "Microsoft Teams (klasik) önbellek dosyaları.".to_string(),
                description_en: |_| "Microsoft Teams (classic) cache files.".to_string(),
                potential_impact_tr: "Teams kapalıyken temizleyin; oturum/veri korunur, önbellek yeniden oluşur.",
                potential_impact_en: "Clean with Teams closed; session/data is kept, the cache is rebuilt.",
                is_selected_by_default: false,
            });
            specs.push(CandidateSpec {
                id: "spotify_cache",
                name_tr: "Spotify Veri/Önbellek (yeniden indirilebilir)",
                name_en: "Spotify Data/Cache (re-downloadable)",
                dir: std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| apd.join("..").join("Local")).join("Spotify").join("Data"),
                max_depth: None, min_age_secs: None, risk_level: RiskLevel::Medium, category_tr: "Uygulama Önbelleği", category_en: "App Cache",
                description_tr: |_| "Spotify yerel veri/önbellek klasörü (parçalı çevrimdışı veriler içerebilir).".to_string(),
                description_en: |_| "Spotify local data/cache folder (may contain partial offline data).".to_string(),
                potential_impact_tr: "Bazı çevrimdışı/önbelleklenmiş içerikler yeniden indirilir. Emin değilseniz seçmeyin.",
                potential_impact_en: "Some offline/cached content will be re-downloaded. If unsure, leave it out.",
                is_selected_by_default: false,
            });
        }

        // 7. HIGH RISK: Downloads older than 30 days
        if let Some(ref up) = user_profile {
            specs.push(CandidateSpec {
                id: "old_downloads",
                name_tr: "İndirilenler (30 Günden Eski Dosyalar)",
                name_en: "Downloads (Files Older Than 30 Days)",
                dir: up.join("Downloads"),
                max_depth: Some(2),
                min_age_secs: Some(30 * 86400),
                risk_level: RiskLevel::High,
                category_tr: "Kullanıcı Dosyaları",
                category_en: "User Files",
                description_tr: |n| {
                    format!(
                        "İndirilenler klasöründe son 30 gündür değiştirilmemiş {} adet dosya.",
                        n
                    )
                },
                description_en: |n| {
                    format!(
                        "{} file(s) in Downloads unchanged for the last 30 days.",
                        n
                    )
                },
                potential_impact_tr: "DİKKAT: Kişisel veya kurulum dosyalarını içerebilir. Varsayılan olarak SEÇİLİ DEĞİLDİR, tek tek onaylayarak temizleyiniz.",
                potential_impact_en: "WARNING: May contain personal or installer files. NOT selected by default — review and approve item by item.",
                is_selected_by_default: false,
            });
        }

        specs
    }

    /// Discovers safe cleanup candidates on the current Windows system.
    pub fn evaluate_system() -> CleanupSummary {
        let mut candidates = Vec::new();
        let mut reclaimable = 0u64;
        let mut low_risk = 0u64;
        let mut med_risk = 0u64;
        let mut high_risk = 0u64;

        for spec in Self::candidate_specs() {
            if !spec.dir.exists() {
                continue;
            }
            let (size, count) = Self::measure(&spec);
            if size == 0 {
                continue;
            }

            match spec.risk_level {
                RiskLevel::Low => low_risk += size,
                RiskLevel::Medium => med_risk += size,
                RiskLevel::High => high_risk += size,
                RiskLevel::CriticalBlocked => continue,
            }
            reclaimable += size;

            candidates.push(CleanupCandidate {
                id: spec.id.to_string(),
                name: crate::i18n::t(spec.name_tr, spec.name_en),
                path: spec.dir.to_string_lossy().to_string(),
                size,
                risk_level: spec.risk_level,
                category: crate::i18n::t(spec.category_tr, spec.category_en),
                description: if crate::i18n::is_en() { (spec.description_en)(count) } else { (spec.description_tr)(count) },
                potential_impact: crate::i18n::t(spec.potential_impact_tr, spec.potential_impact_en),
                is_selected_by_default: spec.is_selected_by_default,
            });
        }

        CleanupSummary {
            total_candidates: candidates.len(),
            estimated_reclaimable_bytes: reclaimable,
            low_risk_bytes: low_risk,
            medium_risk_bytes: med_risk,
            high_risk_bytes: high_risk,
            candidates,
        }
    }

    /// Returns the individual files that belong to a cleanup candidate, using
    /// exactly the same depth / age rules as the analysis. Each request carries
    /// the size and mtime observed now, so the quarantine step aborts for any
    /// file that changes in between.
    pub fn collect_candidate_files(candidate_id: &str) -> Result<Vec<QuarantineRequest>, String> {
        let spec = Self::candidate_specs()
            .into_iter()
            .find(|s| s.id == candidate_id)
            .ok_or_else(|| crate::i18n::t(&format!("Bilinmeyen temizlik adayı: '{}'", candidate_id), &format!("Unknown cleanup candidate: '{}'", candidate_id)))?;

        if !spec.dir.exists() {
            return Ok(Vec::new());
        }

        let mut requests = Vec::new();
        Self::for_each_matching_file(&spec.dir, spec.max_depth, spec.min_age_secs, |path, meta, mtime| {
            requests.push(QuarantineRequest {
                path: path.to_string_lossy().to_string(),
                expected_size: Some(meta.len()),
                expected_modified: Some(mtime),
            });
        });
        Ok(requests)
    }

    fn measure(spec: &CandidateSpec) -> (u64, usize) {
        let mut size = 0u64;
        let mut count = 0usize;
        Self::for_each_matching_file(&spec.dir, spec.max_depth, spec.min_age_secs, |_, meta, _| {
            size += meta.len();
            count += 1;
        });
        (size, count)
    }

    /// Walks `dir` without following links/junctions and calls `f` for every
    /// regular file that passes the age filter and is not a protected path.
    fn for_each_matching_file<F>(dir: &Path, max_depth: Option<usize>, min_age_secs: Option<u64>, mut f: F)
    where
        F: FnMut(&Path, &Metadata, u64),
    {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();

        let mut walker = WalkDir::new(dir).follow_links(false);
        if let Some(depth) = max_depth {
            walker = walker.max_depth(depth);
        }

        for entry in walker
            .into_iter()
            .filter_entry(|e| !FilesystemSafety::is_symlink_or_reparse_point(e.path()))
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs());
            let Some(mtime) = mtime else { continue };

            if let Some(age) = min_age_secs {
                if now.saturating_sub(mtime) < age {
                    continue;
                }
            }
            if FilesystemSafety::is_critical_system_path(entry.path()) {
                continue;
            }
            f(entry.path(), &meta, mtime);
        }
    }

    /// Recursively calculates total size of a directory safely ignoring symlinks and errors.
    pub fn calculate_dir_size(dir: &Path) -> u64 {
        let mut total = 0u64;
        Self::for_each_matching_file(dir, None, None, |_, meta, _| total += meta.len());
        total
    }

    /// Calculates size and count of files older than `age_seconds` in temp directory.
    pub fn calculate_old_temp_files(temp_dir: &Path, age_seconds: u64) -> (u64, usize) {
        Self::old_files(temp_dir, 3, age_seconds)
    }

    /// Calculates size and count of files older than `age_seconds`.
    pub fn calculate_old_files(dir: &Path, age_seconds: u64) -> (u64, usize) {
        Self::old_files(dir, 2, age_seconds)
    }

    fn old_files(dir: &Path, depth: usize, age_seconds: u64) -> (u64, usize) {
        let mut size = 0u64;
        let mut count = 0usize;
        Self::for_each_matching_file(dir, Some(depth), Some(age_seconds), |_, meta, _| {
            size += meta.len();
            count += 1;
        });
        (size, count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_candidate_is_rejected() {
        assert!(CleanupPolicy::collect_candidate_files("yok_boyle_bir_aday").is_err());
    }

    #[test]
    fn age_filter_and_metadata_are_applied() {
        let tmp = tempfile::tempdir().unwrap();
        let fresh = tmp.path().join("yeni.tmp");
        std::fs::write(&fresh, b"12345").unwrap();

        let mut seen = Vec::new();
        CleanupPolicy::for_each_matching_file(tmp.path(), None, None, |p, m, _| {
            seen.push((p.to_path_buf(), m.len()))
        });
        assert_eq!(seen, vec![(fresh.clone(), 5)]);

        // A just-written file is younger than one day => excluded
        let mut old = 0;
        CleanupPolicy::for_each_matching_file(tmp.path(), None, Some(86400), |_, _, _| old += 1);
        assert_eq!(old, 0);
    }
}
