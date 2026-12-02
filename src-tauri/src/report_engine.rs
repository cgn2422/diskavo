use std::fs::File;
use std::io::Write;
use std::path::Path;
use serde_json::json;

use crate::models::{CleanupCandidate, DuplicateGroup, FileInfo, FolderInfo, QuarantineRecord};

pub struct ReportEngine;

/// Rapor dosyaları bilgi/başlık satırlarıyla veri tablosunu aynı dosyada
/// birleştirdiği için satırların sütun sayısı farklıdır. Varsayılan `csv`
/// yazıcısı bunu hata sayar ("found record with N fields..."); esnek mod açılır.
fn report_writer(file: File) -> csv::Writer<File> {
    csv::WriterBuilder::new().flexible(true).from_writer(file)
}

impl ReportEngine {
    /// Exports scan results (large files and folders) to a CSV file.
    pub fn export_files_csv(
        target_path: &Path,
        root_path: &str,
        files: &[FileInfo],
        folders: &[FolderInfo],
    ) -> std::io::Result<()> {
        let mut file = File::create(target_path)?;
        // Write UTF-8 BOM for Excel compatibility
        file.write_all(b"\xEF\xBB\xBF")?;

        let mut wtr = report_writer(file);

        // Security notice header
        wtr.write_record(&[
            &crate::i18n::l("# DISKAVO RAPORU", "# DISKAVO REPORT"),
            &*crate::i18n::t("DİKKAT: Bu rapor sisteminizdeki dosya yollarını ve boyutlarını içerir.", "WARNING: This report contains file paths and sizes from your system."),
            "",
            "",
            "",
        ])?;
        wtr.write_record(&[&*crate::i18n::t("Taranan Kök Dizin:", "Scanned root:"), root_path, "", "", ""])?;
        wtr.write_record(&[&*crate::i18n::t("Oluşturulma Tarihi:", "Created at:"), &chrono::Local::now().to_rfc3339(), "", "", ""])?;
        wtr.write_record(&["", "", "", "", ""])?;

        // Section 1: Top Large Files
        wtr.write_record(&[&*crate::i18n::t("--- EN BÜYÜK DOSYALAR ---", "--- LARGEST FILES ---"), "", "", "", ""])?;
        wtr.write_record(&[&*crate::i18n::t("Dosya Adı", "File name"), &*crate::i18n::t("Boyut (Bayt)", "Size (bytes)"), &*crate::i18n::t("Kategori", "Category"), &*crate::i18n::t("Uzantı", "Extension"), &*crate::i18n::t("Tam Yol", "Full path")])?;

        for f in files {
            wtr.write_record(&[
                &f.name,
                &f.size.to_string(),
                f.category.display_name(),
                &f.extension,
                &f.path,
            ])?;
        }

        wtr.write_record(&["", "", "", "", ""])?;

        // Section 2: Top Folders
        wtr.write_record(&[&*crate::i18n::t("--- EN BÜYÜK KLASÖRLER ---", "--- LARGEST FOLDERS ---"), "", "", "", ""])?;
        wtr.write_record(&[&*crate::i18n::t("Klasör Adı", "Folder name"), &*crate::i18n::t("Toplam Boyut (Bayt)", "Total size (bytes)"), &*crate::i18n::t("Dosya Sayısı", "File count"), &*crate::i18n::t("Alt Dizin Sayısı", "Subdirectory count"), &*crate::i18n::t("Tam Yol", "Full path")])?;

        for d in folders {
            wtr.write_record(&[
                &d.name,
                &d.size.to_string(),
                &d.file_count.to_string(),
                &d.dir_count.to_string(),
                &d.path,
            ])?;
        }

        wtr.flush()?;
        Ok(())
    }

    /// Exports duplicate groups to CSV.
    pub fn export_duplicates_csv(
        target_path: &Path,
        root_path: &str,
        groups: &[DuplicateGroup],
    ) -> std::io::Result<()> {
        let mut file = File::create(target_path)?;
        file.write_all(b"\xEF\xBB\xBF")?;

        let mut wtr = report_writer(file);
        wtr.write_record(&[
            &*crate::i18n::t("# DISKAVO YİNELENEN DOSYA RAPORU", "# DISKAVO DUPLICATE FILES REPORT"),
            &*crate::i18n::t("DİKKAT: Bu rapor dosya yolları içerir.", "WARNING: This report contains file paths."),
            "",
            "",
        ])?;
        wtr.write_record(&[&*crate::i18n::t("Kök Dizin:", "Root folder:"), root_path, "", ""])?;
        wtr.write_record(&[&*crate::i18n::t("Grup Hash (SHA-256)", "Group hash (SHA-256)"), &*crate::i18n::t("Dosya Boyutu (Bayt)", "File size (bytes)"), &*crate::i18n::t("Boşa Harcanan (Bayt)", "Wasted (bytes)"), &*crate::i18n::t("Dosya Yolu", "File path")])?;

        for g in groups {
            for f in &g.files {
                wtr.write_record(&[
                    &g.hash,
                    &g.size.to_string(),
                    &g.wasted_bytes.to_string(),
                    &f.path,
                ])?;
            }
        }

        wtr.flush()?;
        Ok(())
    }

    /// Exports cleanup candidates to CSV.
    pub fn export_cleanup_csv(
        target_path: &Path,
        candidates: &[CleanupCandidate],
    ) -> std::io::Result<()> {
        let mut file = File::create(target_path)?;
        file.write_all(b"\xEF\xBB\xBF")?;

        let mut wtr = report_writer(file);
        wtr.write_record(&[&*crate::i18n::t("# DISKAVO TEMİZLİK ÖNERİLERİ RAPORU", "# DISKAVO CLEANUP RECOMMENDATIONS REPORT"), "", "", "", ""])?;
        wtr.write_record(&[&*crate::i18n::t("Öğe Adı", "Item name"), &*crate::i18n::t("Kategori", "Category"), &*crate::i18n::t("Risk Seviyesi", "Risk level"), &*crate::i18n::t("Tahmini Boyut (Bayt)", "Estimated size (bytes)"), &*crate::i18n::t("Konum", "Location"), &*crate::i18n::t("Potansiyel Etki", "Potential impact")])?;

        for c in candidates {
            wtr.write_record(&[
                &c.name,
                &c.category,
                c.risk_level.display_name(),
                &c.size.to_string(),
                &c.path,
                &c.potential_impact,
            ])?;
        }

        wtr.flush()?;
        Ok(())
    }

    /// Exports quarantine records to CSV.
    pub fn export_quarantine_csv(
        target_path: &Path,
        records: &[QuarantineRecord],
    ) -> std::io::Result<()> {
        let mut file = File::create(target_path)?;
        file.write_all(b"\xEF\xBB\xBF")?;

        let mut wtr = report_writer(file);
        wtr.write_record(&[&*crate::i18n::t("# DISKAVO KARANTİNA GEÇMİŞİ", "# DISKAVO QUARANTINE HISTORY"), "", "", "", "", ""])?;
        wtr.write_record(&["ID", "Orijinal Yol", "Karantina Konumu", &*crate::i18n::t("Boyut (Bayt)", "Size (bytes)"), "SHA-256", "Tarih", "Durum"])?;

        for r in records {
            let status_str = match r.status {
                crate::models::QuarantineStatus::Quarantined => "Karantinada",
                crate::models::QuarantineStatus::Restored => &*crate::i18n::t("Geri Yüklendi", "Restored"),
                crate::models::QuarantineStatus::PermanentlyDeleted => &*crate::i18n::t("Kalıcı Olarak Silindi", "Permanently deleted"),
            };
            wtr.write_record(&[
                &r.id.to_string(),
                &r.original_path,
                &r.quarantine_path,
                &r.size.to_string(),
                &r.sha256,
                &r.quarantined_at,
                status_str,
            ])?;
        }

        wtr.flush()?;
        Ok(())
    }

    /// Generic JSON exporter with metadata and disclaimer.
    pub fn export_json<T: serde::Serialize>(
        target_path: &Path,
        report_title: &str,
        data: &T,
    ) -> std::io::Result<()> {
        let report_object = json!({
            "disclaimer": &*crate::i18n::t(
                "DISKAVO RAPORU: Bu dosya yerel dosya yollarınızı ve meta verilerinizi içerir. Güvenliğiniz için gizli tutunuz.",
                "DISKAVO REPORT: This file contains your local file paths and metadata. Keep it private for your safety.",
            ),
            "application": &*crate::i18n::t("Diskavo Windows 10 Disk Analizörü", "Diskavo Windows 10 Disk Analyzer"),
            "version": "1.0.0",
            "generated_at": chrono::Local::now().to_rfc3339(),
            "report_title": report_title,
            "data": data,
        });

        let file = File::create(target_path)?;
        serde_json::to_writer_pretty(file, &report_object)?;
        Ok(())
    }

    pub fn export_html<T: serde::Serialize>(
        target_path: &Path,
        report_title: &str,
        data: &T,
    ) -> std::io::Result<()> {
        let json = serde_json::to_string_pretty(data).unwrap_or_else(|_| "{}".to_string());
        let safe_json = json.replace("</", "<\\/");
        let html = format!(r#"<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Diskavo - {title}</title>
<style>body{{font-family:Segoe UI,Arial,sans-serif;background:#f8f6f2;color:#262420;margin:24px}} .card{{background:#fffdf9;border:1px solid #e0dbd2;border-radius:12px;padding:16px}} pre{{white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.5}} .muted{{color:#5e584f}} h1{{margin:0 0 4px;font-size:22px}} .warn{{background:#faefd8;border:1px solid #d9a452;padding:10px 12px;border-radius:8px;margin:12px 0}}</style>
</head><body>
<h1>Diskavo — {title}</h1>
<p class="muted">{dateLabel}: {date} · Sürüm 1.0.0</p>
<div class="warn"><strong>{warningLabel}</strong> {warningText}</div>
<div class="card"><pre id="data"></pre></div>
<script>const data = {data}; document.getElementById('data').textContent = JSON.stringify(data, null, 2);</script>
</body></html>"#,
            title = report_title.replace('<', "&lt;"),
            date = chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
            data = safe_json,
            dateLabel = &crate::i18n::l("Oluşturulma", "Created"),
            warningLabel = &crate::i18n::l("Dikkat:", "Warning:"),
            warningText = &crate::i18n::l(
                "Bu rapor dosya yolları ve meta veriler içerir. Paylaşmadan önce kontrol edin.",
                "This report contains file paths and metadata. Review before sharing.",
            ),
        );
        std::fs::write(target_path, html)
    }
}
