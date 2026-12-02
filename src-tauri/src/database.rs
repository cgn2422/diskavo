use rusqlite::{params, Connection, Result};
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use crate::models::{
    QuarantineRecord, QuarantineStatus, ScanHistoryRecord, StartupChange, StartupImpact,
    StoredStartupItem,
};

pub struct DatabaseManager {
    conn: Mutex<Connection>,
    _db_path: PathBuf,
}

impl DatabaseManager {
    /// Initializes or opens the SQLite database at the specified path.
    pub fn new(db_path: PathBuf) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        let conn = Connection::open(&db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             
             CREATE TABLE IF NOT EXISTS scan_history (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 root_path TEXT NOT NULL,
                 total_files INTEGER NOT NULL,
                 total_bytes INTEGER NOT NULL,
                 duration_ms INTEGER NOT NULL,
                 scanned_at TEXT NOT NULL
             );

             CREATE TABLE IF NOT EXISTS quarantine (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 original_path TEXT NOT NULL,
                 quarantine_path TEXT NOT NULL,
                 size INTEGER NOT NULL,
                 sha256 TEXT NOT NULL,
                 quarantined_at TEXT NOT NULL,
                 status TEXT NOT NULL
             );

             CREATE TABLE IF NOT EXISTS settings (
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );

             /* Her taramanın en büyük klasörleri: büyüme karşılaştırması
                için anlık görüntü. Tarama başına en fazla ~100 satır tutulur. */
             CREATE TABLE IF NOT EXISTS scan_folder_snapshots (
                 scan_id INTEGER NOT NULL,
                 path TEXT NOT NULL,
                 size INTEGER NOT NULL,
                 file_count INTEGER NOT NULL,
                 PRIMARY KEY (scan_id, path)
             );

             CREATE INDEX IF NOT EXISTS idx_scan_folder_snapshots_scan
                 ON scan_folder_snapshots(scan_id);

             CREATE TABLE IF NOT EXISTS startup_items (
                 item_key TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 command TEXT NOT NULL,
                 location TEXT NOT NULL,
                 root_tag TEXT NOT NULL,
                 entry_name TEXT NOT NULL,
                 original_path TEXT NOT NULL DEFAULT '',
                 backup_path TEXT NOT NULL DEFAULT '',
                 is_enabled INTEGER NOT NULL DEFAULT 1,
                 is_protected INTEGER NOT NULL DEFAULT 0,
                 impact TEXT NOT NULL DEFAULT 'Low',
                 impact_description TEXT NOT NULL DEFAULT '',
                 first_seen_at TEXT NOT NULL,
                 last_changed_at TEXT NOT NULL
             );

             CREATE TABLE IF NOT EXISTS startup_audit (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 item_key TEXT NOT NULL,
                 item_name TEXT NOT NULL,
                 action TEXT NOT NULL,
                 changed_at TEXT NOT NULL
             );

             CREATE TABLE IF NOT EXISTS lifecycle_operations (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 op_type TEXT NOT NULL,
                 status TEXT NOT NULL,
                 created_at TEXT NOT NULL,
                 source_json TEXT NOT NULL,
                 dest_path TEXT NOT NULL,
                 total_bytes INTEGER NOT NULL,
                 manifest_json TEXT NOT NULL,
                 undo_json TEXT NOT NULL,
                 note TEXT NOT NULL DEFAULT ''
             );

             CREATE TABLE IF NOT EXISTS icon_cache (
                 cache_key TEXT PRIMARY KEY,
                 icon_data TEXT NOT NULL,
                 updated_at TEXT NOT NULL
             );"
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
            _db_path: db_path,
        })
    }

    /// Locks the connection. A panic in another thread while holding the lock
    /// "poisons" the mutex; the SQLite connection itself is still valid, so we
    /// recover the guard instead of crashing every later command.
    fn lock_conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Default application database path in LocalAppData
    pub fn default_path() -> PathBuf {
        match crate::appdirs::local_dir() {
            Some(dir) => dir.join(crate::appdirs::DB_FILE),
            None => PathBuf::from("./diskavo.db"),
        }
    }

    pub fn insert_scan_history(
        &self,
        root_path: &str,
        total_files: u64,
        total_bytes: u64,
        duration_ms: u64,
    ) -> Result<i64> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO scan_history (root_path, total_files, total_bytes, duration_ms, scanned_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![root_path, total_files as i64, total_bytes as i64, duration_ms as i64, now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Bir taramanın klasör anlık görüntüsünü tek işlemde yazar.
    /// `folders`: (tam yol, boyut, dosya sayısı).
    pub fn insert_folder_snapshot(&self, scan_id: i64, folders: &[(String, u64, u64)]) -> Result<()> {
        if folders.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock_conn();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO scan_folder_snapshots (scan_id, path, size, file_count)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (path, size, file_count) in folders {
                stmt.execute(params![scan_id, path, *size as i64, *file_count as i64])?;
            }
        }
        tx.commit()
    }

    pub fn get_folder_snapshot(&self, scan_id: i64) -> Result<Vec<(String, u64, u64)>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT path, size, file_count FROM scan_folder_snapshots WHERE scan_id = ?1 ORDER BY size DESC",
        )?;
        let rows = stmt.query_map(params![scan_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)? as u64,
                row.get::<_, i64>(2)? as u64,
            ))
        })?;
        let mut result = Vec::new();
        for r in rows {
            result.push(r?);
        }
        Ok(result)
    }

    /// Anlık görüntüsü olan en son tarama(lar). `root_path` verilirse yalnızca
    /// o konumun taramaları döner (büyüme raporu aynı klasörü karşılaştırmalı).
    pub fn get_latest_scans_with_snapshots(
        &self,
        root_path: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ScanHistoryRecord>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT s.id, s.root_path, s.total_files, s.total_bytes, s.duration_ms, s.scanned_at
             FROM scan_history s
             WHERE EXISTS (SELECT 1 FROM scan_folder_snapshots f WHERE f.scan_id = s.id)
               AND (?1 IS NULL OR s.root_path = ?1)
             ORDER BY s.id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![root_path, limit as i64], |row| {
            Ok(ScanHistoryRecord {
                id: row.get(0)?,
                root_path: row.get(1)?,
                total_files: row.get::<_, i64>(2)? as u64,
                total_bytes: row.get::<_, i64>(3)? as u64,
                duration_ms: row.get::<_, i64>(4)? as u64,
                scanned_at: row.get(5)?,
            })
        })?;
        let mut result = Vec::new();
        for r in rows {
            result.push(r?);
        }
        Ok(result)
    }

    pub fn get_previous_scan_with_snapshot(
        &self,
        root_path: &str,
        before_id: i64,
    ) -> Result<Option<ScanHistoryRecord>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT s.id, s.root_path, s.total_files, s.total_bytes, s.duration_ms, s.scanned_at
             FROM scan_history s
             WHERE EXISTS (SELECT 1 FROM scan_folder_snapshots f WHERE f.scan_id = s.id)
               AND s.root_path = ?1 AND s.id < ?2
             ORDER BY s.id DESC
             LIMIT 1",
        )?;
        let mut rows = stmt.query_map(params![root_path, before_id], |row| {
            Ok(ScanHistoryRecord {
                id: row.get(0)?,
                root_path: row.get(1)?,
                total_files: row.get::<_, i64>(2)? as u64,
                total_bytes: row.get::<_, i64>(3)? as u64,
                duration_ms: row.get::<_, i64>(4)? as u64,
                scanned_at: row.get(5)?,
            })
        })?;
        match rows.next() {
            Some(r) => Ok(Some(r?)),
            None => Ok(None),
        }
    }

    pub fn get_scan_history(&self, limit: usize) -> Result<Vec<ScanHistoryRecord>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT id, root_path, total_files, total_bytes, duration_ms, scanned_at
             FROM scan_history
             ORDER BY id DESC
             LIMIT ?1",
        )?;

        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(ScanHistoryRecord {
                id: row.get(0)?,
                root_path: row.get(1)?,
                total_files: row.get::<_, i64>(2)? as u64,
                total_bytes: row.get::<_, i64>(3)? as u64,
                duration_ms: row.get::<_, i64>(4)? as u64,
                scanned_at: row.get(5)?,
            })
        })?;

        let mut result = Vec::new();
        for r in rows {
            result.push(r?);
        }
        Ok(result)
    }

    pub fn insert_quarantine_record(
        &self,
        original_path: &str,
        quarantine_path: &str,
        size: u64,
        sha256: &str,
    ) -> Result<i64> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO quarantine (original_path, quarantine_path, size, sha256, quarantined_at, status)
             VALUES (?1, ?2, ?3, ?4, ?5, 'Quarantined')",
            params![original_path, quarantine_path, size as i64, sha256, now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn update_quarantine_status(&self, id: i64, status: QuarantineStatus) -> Result<()> {
        let conn = self.lock_conn();
        let status_str = match status {
            QuarantineStatus::Quarantined => "Quarantined",
            QuarantineStatus::Restored => "Restored",
            QuarantineStatus::PermanentlyDeleted => "PermanentlyDeleted",
        };
        conn.execute(
            "UPDATE quarantine SET status = ?1 WHERE id = ?2",
            params![status_str, id],
        )?;
        Ok(())
    }

    pub fn get_quarantine_records(&self) -> Result<Vec<QuarantineRecord>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT id, original_path, quarantine_path, size, sha256, quarantined_at, status
             FROM quarantine
             ORDER BY id DESC",
        )?;

        let rows = stmt.query_map([], |row| {
            let status_str: String = row.get(6)?;
            let status = match status_str.as_str() {
                "Restored" => QuarantineStatus::Restored,
                "PermanentlyDeleted" => QuarantineStatus::PermanentlyDeleted,
                _ => QuarantineStatus::Quarantined,
            };

            Ok(QuarantineRecord {
                id: row.get(0)?,
                original_path: row.get(1)?,
                quarantine_path: row.get(2)?,
                size: row.get::<_, i64>(3)? as u64,
                sha256: row.get(4)?,
                quarantined_at: row.get(5)?,
                status,
            })
        })?;

        let mut result = Vec::new();
        for r in rows {
            result.push(r?);
        }
        Ok(result)
    }

    pub fn get_quarantine_record_by_id(&self, id: i64) -> Result<Option<QuarantineRecord>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT id, original_path, quarantine_path, size, sha256, quarantined_at, status
             FROM quarantine
             WHERE id = ?1",
        )?;

        let mut rows = stmt.query(params![id])?;
        if let Some(row) = rows.next()? {
            let status_str: String = row.get(6)?;
            let status = match status_str.as_str() {
                "Restored" => QuarantineStatus::Restored,
                "PermanentlyDeleted" => QuarantineStatus::PermanentlyDeleted,
                _ => QuarantineStatus::Quarantined,
            };
            Ok(Some(QuarantineRecord {
                id: row.get(0)?,
                original_path: row.get(1)?,
                quarantine_path: row.get(2)?,
                size: row.get::<_, i64>(3)? as u64,
                sha256: row.get(4)?,
                quarantined_at: row.get(5)?,
                status,
            }))
        } else {
            Ok(None)
        }
    }

    // ---------- Başlangıç Programları ----------

    fn impact_from_str(s: &str) -> StartupImpact {
        match s {
            "Medium" => StartupImpact::Medium,
            "High" => StartupImpact::High,
            _ => StartupImpact::Low,
        }
    }

    fn impact_to_str(i: StartupImpact) -> &'static str {
        match i {
            StartupImpact::Low => "Low",
            StartupImpact::Medium => "Medium",
            StartupImpact::High => "High",
        }
    }

    fn map_startup_row(row: &rusqlite::Row) -> rusqlite::Result<StoredStartupItem> {
        let impact_str: String = row.get(10)?;
        Ok(StoredStartupItem {
            item_key: row.get(0)?,
            name: row.get(1)?,
            command: row.get(2)?,
            location: row.get(3)?,
            root_tag: row.get(4)?,
            entry_name: row.get(5)?,
            original_path: row.get(6)?,
            backup_path: row.get(7)?,
            is_enabled: row.get::<_, i64>(8)? != 0,
            is_protected: row.get::<_, i64>(9)? != 0,
            impact: Self::impact_from_str(&impact_str),
            impact_description: row.get(11)?,
        })
    }

    /// Canlı taramada bulunan öğeyi kaydeder. Öğe yeniden etkin hale
    /// gelmişse devre dışı durumunu ve yedek yolunu temizler.
    pub fn upsert_startup_item(&self, item: &StoredStartupItem) -> Result<()> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO startup_items
                (item_key, name, command, location, root_tag, entry_name,
                 original_path, backup_path, is_enabled, is_protected,
                 impact, impact_description, first_seen_at, last_changed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '', 1, ?8, ?9, ?10, ?11, ?11)
             ON CONFLICT(item_key) DO UPDATE SET
                name = excluded.name,
                command = excluded.command,
                original_path = excluded.original_path,
                is_enabled = 1,
                is_protected = excluded.is_protected,
                impact = excluded.impact,
                impact_description = excluded.impact_description,
                last_changed_at = excluded.last_changed_at",
            params![
                item.item_key,
                item.name,
                item.command,
                item.location,
                item.root_tag,
                item.entry_name,
                item.original_path,
                item.is_protected as i64,
                Self::impact_to_str(item.impact),
                item.impact_description,
                now,
            ],
        )?;
        Ok(())
    }

    /// Öğeyi devre dışı bırakılmış olarak işaretler (kaynak silindikten sonra çağrılır).
    pub fn mark_startup_disabled(&self, item_key: &str, backup_path: &str) -> Result<()> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "UPDATE startup_items
             SET is_enabled = 0, backup_path = ?2, last_changed_at = ?3
             WHERE item_key = ?1",
            params![item_key, backup_path, now],
        )?;
        Ok(())
    }

    /// Öğeyi yeniden etkin olarak işaretler.
    pub fn mark_startup_enabled(&self, item_key: &str) -> Result<()> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "UPDATE startup_items
             SET is_enabled = 1, backup_path = '', last_changed_at = ?2
             WHERE item_key = ?1",
            params![item_key, now],
        )?;
        Ok(())
    }

    pub fn get_startup_items(&self) -> Result<Vec<StoredStartupItem>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT item_key, name, command, location, root_tag, entry_name,
                    original_path, backup_path, is_enabled, is_protected,
                    impact, impact_description
             FROM startup_items
             ORDER BY is_enabled DESC, name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], Self::map_startup_row)?;
        let mut result = Vec::new();
        for r in rows {
            result.push(r?);
        }
        Ok(result)
    }

    pub fn get_startup_item(&self, item_key: &str) -> Result<Option<StoredStartupItem>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT item_key, name, command, location, root_tag, entry_name,
                    original_path, backup_path, is_enabled, is_protected,
                    impact, impact_description
             FROM startup_items
             WHERE item_key = ?1",
        )?;
        let mut rows = stmt.query_map(params![item_key], Self::map_startup_row)?;
        match rows.next() {
            Some(r) => Ok(Some(r?)),
            None => Ok(None),
        }
    }

    pub fn insert_startup_audit(&self, item_key: &str, item_name: &str, action: &str) -> Result<()> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO startup_audit (item_key, item_name, action, changed_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![item_key, item_name, action, now],
        )?;
        Ok(())
    }

    pub fn get_startup_audit(&self, limit: usize) -> Result<Vec<StartupChange>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT id, item_name, action, changed_at
             FROM startup_audit
             ORDER BY id DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(StartupChange {
                id: row.get(0)?,
                item_name: row.get(1)?,
                action: row.get(2)?,
                changed_at: row.get(3)?,
            })
        })?;
        let mut result = Vec::new();
        for r in rows {
            result.push(r?);
        }
        Ok(result)
    }

    // ---------- Ayarlar ----------

    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.lock_conn();
        conn.execute(
            "INSERT INTO settings(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // ---------- İkon önbelleği ----------

    pub fn get_cached_icon(&self, cache_key: &str) -> Result<Option<String>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare("SELECT icon_data FROM icon_cache WHERE cache_key = ?1")?;
        let mut rows = stmt.query(params![cache_key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn set_cached_icon(&self, cache_key: &str, icon_data: &str) -> Result<()> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO icon_cache(cache_key, icon_data, updated_at) VALUES(?1, ?2, ?3)
             ON CONFLICT(cache_key) DO UPDATE SET icon_data = excluded.icon_data, updated_at = excluded.updated_at",
            params![cache_key, icon_data, now],
        )?;
        Ok(())
    }

    // ---------- Yaşam Döngüsü ----------

    pub fn insert_lifecycle_operation(
        &self,
        op_type: &str,
        status: &str,
        source_json: &str,
        dest_path: &str,
        total_bytes: u64,
        manifest_json: &str,
        undo_json: &str,
        note: &str,
    ) -> Result<i64> {
        let conn = self.lock_conn();
        let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        conn.execute(
            "INSERT INTO lifecycle_operations (op_type, status, created_at, source_json, dest_path, total_bytes, manifest_json, undo_json, note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![op_type, status, now, source_json, dest_path, total_bytes as i64, manifest_json, undo_json, note],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn update_lifecycle_status(&self, id: i64, status: &str, note: Option<&str>) -> Result<()> {
        let conn = self.lock_conn();
        if let Some(n) = note {
            conn.execute("UPDATE lifecycle_operations SET status = ?1, note = ?2 WHERE id = ?3", params![status, n, id])?;
        } else {
            conn.execute("UPDATE lifecycle_operations SET status = ?1 WHERE id = ?2", params![status, id])?;
        }
        Ok(())
    }

    pub fn get_lifecycle_operations(&self, limit: usize) -> Result<Vec<(i64, String, String, String, String, String, i64, String, String, String)>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT id, op_type, status, created_at, source_json, dest_path, total_bytes, manifest_json, undo_json, note
             FROM lifecycle_operations ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
            ))
        })?;
        let mut result = Vec::new();
        for r in rows { result.push(r?); }
        Ok(result)
    }

    pub fn get_lifecycle_operation(&self, id: i64) -> Result<Option<(i64, String, String, String, String, String, i64, String, String, String)>> {
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
            "SELECT id, op_type, status, created_at, source_json, dest_path, total_bytes, manifest_json, undo_json, note
             FROM lifecycle_operations WHERE id = ?1",
        )?;
        let mut rows = stmt.query(params![id])?;
        if let Some(row) = rows.next()? {
            Ok(Some((
                row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?,
                row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?, row.get(9)?,
            )))
        } else { Ok(None) }
    }
}
