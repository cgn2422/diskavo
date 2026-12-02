export type FileCategory =
  | 'Video'
  | 'Audio'
  | 'Archive'
  | 'Document'
  | 'Image'
  | 'Executable'
  | 'Code'
  | 'System'
  | 'Other';

export interface DriveInfo {
  name: string;
  mount_point: string;
  total_bytes: number;
  available_bytes: number;
  used_bytes: number;
  file_system: string;
  is_removable: boolean;
}

export interface FileInfo {
  path: string;
  name: string;
  extension: string;
  size: number;
  modified_timestamp: number;
  category: FileCategory;
  is_readonly: boolean;
}

export interface FolderInfo {
  path: string;
  name: string;
  size: number;
  file_count: number;
  dir_count: number;
  modified_timestamp: number;
}

export interface CategoryStat {
  category: FileCategory;
  count: number;
  total_size: number;
}

export interface ExtensionStat {
  extension: string;
  count: number;
  total_size: number;
}

export interface ScanProgress {
  current_path: string;
  scanned_files: number;
  scanned_bytes: number;
  status: string;
  is_cancelled: boolean;
  /** 0-100; -1 = percentage not computable (indeterminate progress). */
  percent: number;
}

/** File to quarantine + its size/date at scan time (race protection). */
export interface QuarantineRequest {
  path: string;
  expected_size: number | null;
  /** Unix seconds; same unit as FileInfo.modified_timestamp. */
  expected_modified: number | null;
}

export interface ScanResult {
  root_path: string;
  total_files: number;
  total_bytes: number;
  duration_ms: number;
  top_files: FileInfo[];
  top_folders: FolderInfo[];
  category_stats: CategoryStat[];
  extension_stats: ExtensionStat[];
  errors: string[];
}

export interface EmptyFolderResult {
  root_path: string;
  folders: string[];
  errors: string[];
}

export interface DuplicateGroup {
  hash: string;
  size: number;
  wasted_bytes: number;
  files: FileInfo[];
}

export interface DuplicateResult {
  root_path: string;
  total_duplicate_groups: number;
  total_duplicate_files: number;
  total_wasted_bytes: number;
  duration_ms: number;
  groups: DuplicateGroup[];
}

export type RiskLevel = 'Low' | 'Medium' | 'High' | 'CriticalBlocked';

export interface CleanupCandidate {
  id: string;
  name: string;
  path: string;
  size: number;
  risk_level: RiskLevel;
  category: string;
  description: string;
  potential_impact: string;
  is_selected_by_default: boolean;
}

export interface CleanupSummary {
  total_candidates: number;
  estimated_reclaimable_bytes: number;
  low_risk_bytes: number;
  medium_risk_bytes: number;
  high_risk_bytes: number;
  candidates: CleanupCandidate[];
}

export type QuarantineStatus = 'Quarantined' | 'Restored' | 'PermanentlyDeleted';

export interface QuarantineRecord {
  id: number;
  original_path: string;
  quarantine_path: string;
  size: number;
  sha256: string;
  quarantined_at: string;
  status: QuarantineStatus;
}

export interface ScanHistoryRecord {
  id: number;
  root_path: string;
  total_files: number;
  total_bytes: number;
  duration_ms: number;
  scanned_at: string;
}

export type GrowthKind = 'grew' | 'shrank' | 'new' | 'removed' | 'unchanged';

/** Folder-level size change between two scans. */
export interface GrowthEntry {
  path: string;
  previous_bytes: number;
  current_bytes: number;
  /** Positive = grew, negative = shrank (bytes). */
  delta_bytes: number;
  kind: GrowthKind;
}

export interface GrowthReport {
  root_path: string;
  previous: ScanHistoryRecord;
  latest: ScanHistoryRecord;
  entries: GrowthEntry[];
  total_delta_bytes: number;
  grew_bytes: number;
  shrank_bytes: number;
  added_bytes: number;
  removed_bytes: number;
  snapshot_folders: number;
}

export interface OperationResult {
  success: boolean;
  message: string;
  affected_count: number;
  freed_bytes: number;
  errors: string[];
}

export interface AdminScanState {
  elevated: boolean;
  backup_privilege: boolean;
  pending_path: string | null;
}

export type StartupImpact = 'Low' | 'Medium' | 'High';

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  publisher: string;
  source_label: string;
  location: string;
  is_enabled: boolean;
  is_protected: boolean;
  impact: StartupImpact;
  impact_description: string;
  icon?: string | null;
}

export interface StartupChange {
  id: number;
  item_name: string;
  action: string;
  changed_at: string;
}

export interface StartupOverview {
  items: StartupItem[];
  recent_changes: StartupChange[];
  enabled_count: number;
  disabled_count: number;
  protected_count: number;
}

// ---------- Assistant / Maintenance / Lifecycle ----------

export interface AssistantRecommendation {
  id: string;
  title: string;
  description: string;
  rationale: string;
  estimated_bytes: number;
  risk: RiskLevel;
  recoverable: boolean;
  action_kind: string;
  action_target: string | null;
  steps: string[];
}

export interface MaintenancePolicy {
  monitor_enabled: boolean;
  disk_usage_warn_percent: number;
  disk_usage_critical_percent: number;
  min_growth_mb: number;
  quarantine_age_warn_days: number;
  lightweight_check_interval_min: number;
}

export interface MaintenanceAlert {
  id: string;
  severity: 'info' | 'warning' | 'critical' | string;
  title: string;
  message: string;
  suggested_action: string;
}

export interface MaintenanceSnapshot {
  policy: MaintenancePolicy;
  drives: DriveInfo[];
  reclaimable_bytes: number;
  quarantine_pending_count: number;
  quarantine_pending_bytes: number;
  quarantine_oldest_days: number | null;
  alerts: MaintenanceAlert[];
  checked_at: string;
}

export interface LifecycleOperation {
  id: number;
  op_type: 'archive' | 'move' | 'freeze' | string;
  status: 'completed' | 'undone' | 'failed' | string;
  created_at: string;
  source_count: number;
  total_bytes: number;
  destination: string;
  note: string;
  can_undo: boolean;
}

export interface LifecycleResult {
  success: boolean;
  message: string;
  operation: LifecycleOperation | null;
  errors: string[];
}

export interface InstalledApp {
  id: string;
  name: string;
  publisher: string;
  version: string;
  install_date: string;
  size_bytes: number | null;
  install_location: string;
  uninstall_string: string;
  source: string;
  display_icon?: string;
  icon?: string | null;
}

export interface AppLeftover {
  id: string;
  path: string;
  size: number;
  /** "file" | "folder" | "registry" */
  kind: 'file' | 'folder' | 'registry';
  reason: string;
}

/** Akıllı Düzenleyici */
export interface OrganizeItem {
  path: string;
  name: string;
  size: number;
  modified: number;
  category: string;
  category_label: string;
  dest_dir: string;
  dest_rel: string;
  confidence: number;
  reason: string;
}
export interface OrganizeSkipped { path: string; reason: string; }
export interface OrganizePlan {
  root: string;
  scanned: number;
  items: OrganizeItem[];
  skipped: OrganizeSkipped[];
  total_bytes: number;
}
export interface OrganizeMoveRequest { path: string; dest_dir: string; }
export interface OrganizeApplyResult { batch_id: string | null; moved: number; bytes: number; skipped: OrganizeSkipped[]; }
export interface OrganizeUndoResult { restored: number; skipped: OrganizeSkipped[]; }
export interface OrganizeBatchSummary { id: string; ts: number; root: string; count: number; bytes: number; undone: boolean; }
export interface OrganizeDefaultFolder { id: string; label: string; path: string; loose_files: number; }
export interface OrganizeTypeShare { category: string; label: string; count: number; bytes: number; }
export interface OrganizeFolderInsight {
  path: string;
  name: string;
  total_files: number;
  total_bytes: number;
  oldest: number;
  newest: number;
  top_types: OrganizeTypeShare[];
  kind: string;
  kind_label: string;
  explanation: string;
  truncated: boolean;
}
export interface OrganizeFolderReport { root: OrganizeFolderInsight; children: OrganizeFolderInsight[]; }
