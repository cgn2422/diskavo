use std::sync::Arc;

use diskavo_lib::database::DatabaseManager;
use diskavo_lib::startup_manager::StartupManager;

fn main() {
    let db = Arc::new(DatabaseManager::new(DatabaseManager::default_path()).unwrap());
    let mgr = StartupManager::new(db);
    let ov = mgr.overview().unwrap();
    println!(
        "enabled={} disabled={} protected={} total={}",
        ov.enabled_count,
        ov.disabled_count,
        ov.protected_count,
        ov.items.len()
    );
    for i in &ov.items {
        println!(
            "[{}] {:<28} | {:<24} | {:<38} | {} | {}\n      cmd: {}",
            if i.is_enabled { "ON " } else { "OFF" },
            i.name,
            i.publisher,
            i.source_label,
            i.impact.display_name(),
            if i.is_protected { "PROTECTED" } else { "" },
            i.command
        );
    }
    for c in &ov.recent_changes {
        println!("audit: {} {} {}", c.changed_at, c.action, c.item_name);
    }
}
