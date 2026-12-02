use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveInfo {
    pub name: String,
    pub mount_point: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    pub file_system: String,
    pub is_removable: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum FileCategory {
    Video,
    Audio,
    Archive,
    Document,
    Image,
    Executable,
    Code,
    System,
    Other,
}

impl FileCategory {
    pub fn from_extension(ext: &str) -> Self {
        Self::from_extension_lower(&ext.to_lowercase())
    }

    /// Same as [`Self::from_extension`] but expects an already ASCII-lowercased
    /// extension. Avoids an extra allocation in the scanner hot path.
    pub fn from_extension_lower(ext_lower: &str) -> Self {
        match ext_lower {
            "mp4" | "mkv" | "avi" | "mov" | "wmv" | "flv" | "webm" | "m4v" | "mpeg" | "mpg" => {
                FileCategory::Video
            }
            "mp3" | "wav" | "flac" | "aac" | "ogg" | "wma" | "m4a" | "alac" => FileCategory::Audio,
            "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "iso" | "cab" | "dmg" => {
                FileCategory::Archive
            }
            "pdf" | "docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "txt" | "csv" | "rtf"
            | "odt" | "ods" | "odp" | "epub" | "md" => FileCategory::Document,
            "jpg" | "jpeg" | "png" | "gif" | "bmp" | "webp" | "svg" | "tiff" | "ico" | "raw"
            | "psd" | "ai" => FileCategory::Image,
            "exe" | "msi" | "dll" | "sys" | "bat" | "cmd" | "ps1" | "vbs" => {
                FileCategory::Executable
            }
            "rs" | "ts" | "js" | "py" | "c" | "cpp" | "h" | "cs" | "java" | "go" | "html"
            | "css" | "json" | "xml" | "yaml" | "yml" | "sql" | "sh" => FileCategory::Code,
            _ => FileCategory::Other,
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            FileCategory::Video => "Video",
            FileCategory::Audio => crate::i18n::l("Ses / Müzik", "Audio / Music"),
            FileCategory::Archive => crate::i18n::l("Arşiv / İmaj", "Archive / Image"),
            FileCategory::Document => crate::i18n::l("Belge", "Document"),
            FileCategory::Image => crate::i18n::l("Resim / Görsel", "Image / Picture"),
            FileCategory::Executable => crate::i18n::l("Uygulama / Çalıştırılabilir", "Executable"),
            FileCategory::Code => crate::i18n::l("Kaynak Kodu / Veri", "Source Code / Data"),
            FileCategory::System => crate::i18n::l("Sistem Dosyası", "System File"),
            FileCategory::Other => crate::i18n::l("Diğer", "Other"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub extension: String,
    pub size: u64,
    pub modified_timestamp: u64,
    pub category: FileCategory,
    pub is_readonly: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub modified_timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryStat {
    pub category: FileCategory,
    pub count: u64,
    pub total_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionStat {
    pub extension: String,
    pub count: u64,
    pub total_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanProgress {
    pub current_path: String,
    pub scanned_files: u64,
    pub scanned_bytes: u64,
    pub status: String,
    pub is_cancelled: bool,
    /// 0-100 arası tamamlanma yüzdesi. -1 = yüzde hesaplanamıyor
    /// (ön-sayımdan vazgeçildiğinde belirsiz gösterilir).
    pub percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub root_path: String,
    pub total_files: u64,
    pub total_bytes: u64,
    pub duration_ms: u64,
    pub top_files: Vec<FileInfo>,
    pub top_folders: Vec<FolderInfo>,
    pub category_stats: Vec<CategoryStat>,
    pub extension_stats: Vec<ExtensionStat>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmptyFolderResult {
    pub root_path: String,
    pub folders: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub hash: String,
    pub size: u64,
    pub wasted_bytes: u64,
    pub files: Vec<FileInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateResult {
    pub root_path: String,
    pub total_duplicate_groups: usize,
    pub total_duplicate_files: usize,
    pub total_wasted_bytes: u64,
    pub duration_ms: u64,
    pub groups: Vec<DuplicateGroup>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RiskLevel {
    Low,
    Medium,
    High,
    CriticalBlocked,
}

impl RiskLevel {
    pub fn display_name(&self) -> &'static str {
        match self {
            RiskLevel::Low => crate::i18n::l("Düşük Risk", "Low Risk"),
            RiskLevel::Medium => crate::i18n::l("Orta Risk", "Medium Risk"),
            RiskLevel::High => crate::i18n::l("Yüksek Risk", "High Risk"),
            RiskLevel::CriticalBlocked => crate::i18n::l("Engellendi (Kritik Sistem)", "Blocked (Critical System)"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupCandidate {
    pub id: String,
    pub name: String,
    pub path: String,
    pub size: u64,
    pub risk_level: RiskLevel,
    pub category: String,
    pub description: String,
    pub potential_impact: String,
    pub is_selected_by_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupSummary {
    pub total_candidates: usize,
    pub estimated_reclaimable_bytes: u64,
    pub low_risk_bytes: u64,
    pub medium_risk_bytes: u64,
    pub high_risk_bytes: u64,
    pub candidates: Vec<CleanupCandidate>,
}

/// A single file the user asked to quarantine, together with the metadata
/// observed at scan time. When `expected_size` / `expected_modified` are set,
/// the move is aborted if the file changed after the scan (race protection).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuarantineRequest {
    pub path: String,
    #[serde(default)]
    pub expected_size: Option<u64>,
    /// Unix seconds, same unit as `FileInfo::modified_timestamp`.
    #[serde(default)]
    pub expected_modified: Option<u64>,
}

impl QuarantineRequest {
    pub fn unchecked(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            expected_size: None,
            expected_modified: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum QuarantineStatus {
    Quarantined,
    Restored,
    PermanentlyDeleted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuarantineRecord {
    pub id: i64,
    pub original_path: String,
    pub quarantine_path: String,
    pub size: u64,
    pub sha256: String,
    pub quarantined_at: String,
    pub status: QuarantineStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanHistoryRecord {
    pub id: i64,
    pub root_path: String,
    pub total_files: u64,
    pub total_bytes: u64,
    pub duration_ms: u64,
    pub scanned_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperationResult {
    pub success: bool,
    pub message: String,
    pub affected_count: usize,
    pub freed_bytes: u64,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum StartupImpact {
    Low,
    Medium,
    High,
}

impl StartupImpact {
    pub fn display_name(&self) -> &'static str {
        match self {
            StartupImpact::Low => crate::i18n::l("Düşük Etki", "Low Impact"),
            StartupImpact::Medium => crate::i18n::l("Orta Etki", "Medium Impact"),
            StartupImpact::High => crate::i18n::l("Yüksek Etki", "High Impact"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupItem {
    pub id: String,
    pub name: String,
    pub command: String,
    pub publisher: String,
    pub source_label: String,
    pub location: String,
    pub is_enabled: bool,
    pub is_protected: bool,
    pub impact: StartupImpact,
    pub impact_description: String,
    /// Uygulama simgesi (data:image/png;base64,...), bulunabildiyse.
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupChange {
    pub id: i64,
    pub item_name: String,
    pub action: String,
    pub changed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupOverview {
    pub items: Vec<StartupItem>,
    pub recent_changes: Vec<StartupChange>,
    pub enabled_count: usize,
    pub disabled_count: usize,
    pub protected_count: usize,
}

/// Veritabanında saklanan başlangıç öğesi kaydı. Devre dışı bırakılan
/// öğelerin geri yüklenmesi için gereken tüm koordinatları içerir.
#[derive(Debug, Clone)]
pub struct StoredStartupItem {
    pub item_key: String,
    pub name: String,
    pub command: String,
    pub location: String,
    pub root_tag: String,
    pub entry_name: String,
    pub original_path: String,
    pub backup_path: String,
    pub is_enabled: bool,
    pub is_protected: bool,
    pub impact: StartupImpact,
    pub impact_description: String,
}

// ---------- Akıllı Depolama Asistanı ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistantRecommendation {
    pub id: String,
    pub title: String,
    pub description: String,
    pub rationale: String,
    pub estimated_bytes: u64,
    pub risk: RiskLevel,
    pub recoverable: bool,
    pub action_kind: String, // "cleanup_candidate" | "quarantine" | "review_duplicates" | "review_large" | "navigate"
    pub action_target: Option<String>,
    pub steps: Vec<String>,
}

// ---------- Otomatik Bakım & İzleme Merkezi ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaintenancePolicy {
    pub monitor_enabled: bool,
    pub disk_usage_warn_percent: u8,
    pub disk_usage_critical_percent: u8,
    pub min_growth_mb: u64,
    pub quarantine_age_warn_days: u32,
    pub lightweight_check_interval_min: u32,
}

impl Default for MaintenancePolicy {
    fn default() -> Self {
        Self {
            monitor_enabled: true,
            disk_usage_warn_percent: 85,
            disk_usage_critical_percent: 92,
            min_growth_mb: 1024,
            quarantine_age_warn_days: 14,
            lightweight_check_interval_min: 60,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaintenanceAlert {
    pub id: String,
    pub severity: String, // info | warning | critical
    pub title: String,
    pub message: String,
    pub suggested_action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaintenanceSnapshot {
    pub policy: MaintenancePolicy,
    pub drives: Vec<DriveInfo>,
    pub reclaimable_bytes: u64,
    pub quarantine_pending_count: usize,
    pub quarantine_pending_bytes: u64,
    pub quarantine_oldest_days: Option<u32>,
    pub alerts: Vec<MaintenanceAlert>,
    pub checked_at: String,
}

// ---------- Güvenli Dosya Yaşam Döngüsü ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LifecycleOperation {
    pub id: i64,
    pub op_type: String, // archive | move | freeze
    pub status: String,   // completed | undone | failed
    pub created_at: String,
    pub source_count: usize,
    pub total_bytes: u64,
    pub destination: String,
    pub note: String,
    pub can_undo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LifecycleResult {
    pub success: bool,
    pub message: String,
    pub operation: Option<LifecycleOperation>,
    pub errors: Vec<String>,
}

// ---------- Büyüme Dedektifi ----------

/// Bir klasörün iki tarama arasındaki boyut değişimi.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrowthEntry {
    pub path: String,
    pub previous_bytes: u64,
    pub current_bytes: u64,
    /// Pozitif = büyüdü, negatif = küçüldü (bayt).
    pub delta_bytes: i64,
    /// grew | shrank | new | removed | unchanged
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrowthReport {
    pub root_path: String,
    pub previous: ScanHistoryRecord,
    pub latest: ScanHistoryRecord,
    pub entries: Vec<GrowthEntry>,
    /// İki taramanın toplam boyut farkı (bayt, işaretli).
    pub total_delta_bytes: i64,
    pub grew_bytes: u64,
    pub shrank_bytes: u64,
    /// Yeni görünen klasörlerin toplam boyutu.
    pub added_bytes: u64,
    /// Artık ilk listede olmayan klasörlerin önceki boyutu.
    pub removed_bytes: u64,
    pub snapshot_folders: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledApp {
    pub id: String,
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub install_date: String,
    pub size_bytes: Option<u64>,
    pub install_location: String,
    pub uninstall_string: String,
    pub source: String,
    /// Kayıt defterindeki DisplayIcon değeri (ikon çözümleme için).
    #[serde(default)]
    pub display_icon: String,
    /// Uygulama simgesi (data:image/png;base64,...), bulunabildiyse.
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppLeftover {
    pub id: String,
    pub path: String,
    pub size: u64,
    /// "file" | "folder" | "registry"
    pub kind: String,
    pub reason: String,
}
