use image::imageops::FilterType;
use image::GenericImageView;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

use crate::filesystem_safety::FilesystemSafety;

#[derive(serde::Serialize, Clone)]
pub struct SimilarFile {
    pub path: String,
    pub size: u64,
    pub modified: u64,
    pub width: u32,
    pub height: u32,
}

#[derive(serde::Serialize, Clone)]
pub struct SimilarGroup {
    pub files: Vec<SimilarFile>,
    pub suggested_keep: String,
    pub reclaimable_bytes: u64,
}

fn dhash_and_dims(path: &Path) -> Option<(u64, u32, u32)> {
    let img = image::open(path).ok()?;
    let (w, h) = img.dimensions();
    let gray = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut hash: u64 = 0;
    for y in 0..8u32 {
        for x in 0..8u32 {
            let left = gray.get_pixel(x, y)[0];
            let right = gray.get_pixel(x + 1, y)[0];
            hash = (hash << 1) | if left > right { 1 } else { 0 };
        }
    }
    Some((hash, w, h))
}

fn hamming(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Finds groups of visually similar images (dHash). Returns groups with file details and keep suggestion.
pub fn find_similar_images(root: &Path, cancel: &AtomicBool, max_files: usize) -> (Vec<SimilarGroup>, Vec<String>) {
    let mut items: Vec<(SimilarFile, u64)> = Vec::new();
    let mut errors = Vec::new();
    let exts = ["jpg", "jpeg", "png", "bmp", "gif", "webp", "tif", "tiff"];

    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| !FilesystemSafety::is_symlink_or_reparse_point(e.path()))
    {
        if cancel.load(Ordering::Relaxed) || items.len() >= max_files { break; }
        let entry = match entry { Ok(e) => e, Err(e) => { errors.push(e.to_string()); continue; } };
        if !entry.file_type().is_file() { continue; }
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if !exts.contains(&ext.as_str()) { continue; }

        let meta = match std::fs::metadata(path) { Ok(m) => m, Err(_) => continue };
        let size = meta.len();
        let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        if let Some((h, w, height)) = dhash_and_dims(path) {
            items.push((SimilarFile { path: path.to_string_lossy().to_string(), size, modified, width: w, height }, h));
        }
    }

    let n = items.len();
    if n < 2 { return (Vec::new(), errors); }

    // Union-find grouping
    let mut parent: Vec<usize> = (0..n).collect();
    fn findp(parent: &mut [usize], i: usize) -> usize { if parent[i]==i {i} else { let p=findp(parent,parent[i]); parent[i]=p; p } }
    fn union(parent: &mut [usize], a: usize, b: usize) { let pa=findp(parent,a); let pb=findp(parent,b); if pa!=pb { parent[pb]=pa; } }

    // O(n^2) is fine for max_files (default 1500)
    for i in 0..n {
        if cancel.load(Ordering::Relaxed) { break; }
        for j in (i+1)..n {
            if hamming(items[i].1, items[j].1) <= 6 { union(&mut parent, i, j); }
        }
    }

    let mut map: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..n { let r = findp(&mut parent, i); map.entry(r).or_default().push(i); }

    let mut groups: Vec<SimilarGroup> = Vec::new();
    for idxs in map.into_values() {
        if idxs.len() < 2 { continue; }
        let mut files: Vec<SimilarFile> = idxs.iter().map(|&i| items[i].0.clone()).collect();
        // Keep suggestion: highest resolution, then file size, then newest
        files.sort_by(|a, b| {
            let ap = (a.width as u64) * (a.height as u64);
            let bp = (b.width as u64) * (b.height as u64);
            bp.cmp(&ap).then(b.size.cmp(&a.size)).then(b.modified.cmp(&a.modified))
        });
        let suggested_keep = files[0].path.clone();
        let keep_size = files[0].size;
        let total: u64 = files.iter().map(|f| f.size).sum();
        let reclaimable_bytes = total.saturating_sub(keep_size);
        // For display, sort others by size desc after keep
        let keep = files.remove(0);
        files.sort_by(|a,b| b.size.cmp(&a.size));
        files.insert(0, keep);
        groups.push(SimilarGroup { files, suggested_keep, reclaimable_bytes });
    }

    groups.sort_by(|a,b| b.reclaimable_bytes.cmp(&a.reclaimable_bytes).then(b.files.len().cmp(&a.files.len())));
    (groups, errors)
}
