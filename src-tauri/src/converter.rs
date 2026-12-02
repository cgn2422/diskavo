//! Hızlı dosya dönüştürücü.
//!
//! Harici program veya bulut servisi kullanmaz: tüm dönüşümler yerelde,
//! mevcut crate'lerle (zip, flate2, image, csv, serde_json) yapılır.
//!
//! Desteklenen yönler:
//! - PDF  → TXT / DOCX / MD / HTML  (metin tabanlı PDF'ler; taranmış görüntü PDF'leri metin içermez)
//! - DOCX → TXT / MD / HTML / PDF
//! - TXT, MD, HTML, CSV, JSON → TXT / MD / HTML / DOCX / PDF
//! - CSV ↔ JSON ↔ XLSX (Excel) ve CSV/JSON/XLSX → Markdown tablosu
//! - TXT / MD → XLSX
//! - CSV / JSON / XLSX → PDF, TXT
//! - PNG/JPG/WEBP/BMP/GIF → PDF
//! - PNG/JPG/WEBP/BMP/GIF ↔ PNG/JPG/WEBP/BMP/GIF  (görsel ↔ görsel; JPEG çıktıda
//!   şeffaflık beyaz zemine harmanlanır)
//!
//! Sınır: PDF çıktısı gömülü yazı tipi kullanmaz (Helvetica/WinAnsi). Bu nedenle
//! ı, İ, ş, Ş, ğ, Ğ karakterleri PDF'te sadeleştirilir (i, I, s, S, g, G);
//! ç, ö, ü gibi Latin-1 karakterleri korunur.

use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

use flate2::read::ZlibDecoder;
use tauri::State;

use crate::commands::AppState;

/// Tek bir dönüşümün sonucu.
#[derive(serde::Serialize)]
pub struct ConvertOutcome {
    pub output_path: String,
    pub written_bytes: u64,
    pub source_format: String,
    pub target_format: String,
    pub note: String,
}

const TEXT_FORMATS: [&str; 6] = ["txt", "md", "html", "docx", "csv", "json"];
const IMAGE_FORMATS: [&str; 6] = ["png", "jpg", "jpeg", "webp", "bmp", "gif"];

pub fn extension_of(path: &str) -> String {
    Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn is_image(ext: &str) -> bool {
    IMAGE_FORMATS.contains(&ext)
}

/// Kaynak dosya için desteklenen hedef biçimler.
pub fn targets_for(ext: &str) -> Vec<String> {
    let list: Vec<&str> = match ext {
        "pdf" => vec!["txt", "docx", "md", "html"],
        "docx" => vec!["txt", "md", "html", "pdf"],
        "html" | "htm" => vec!["txt", "md", "pdf", "docx"],
        "md" | "markdown" => vec!["txt", "html", "pdf", "docx", "xlsx"],
        "csv" => vec!["json", "xlsx", "md", "txt", "pdf"],
        "json" => vec!["csv", "xlsx", "md", "txt", "pdf"],
        "xlsx" => vec!["csv", "json", "md", "txt", "pdf"],
        e if is_image(e) => vec!["png", "jpg", "webp", "bmp", "gif", "pdf"]
            .into_iter()
            .filter(|t| {
                if *t == e {
                    return false;
                }
                // jpeg kaynakta "jpg" hedefini de filtrele (aynı format)
                if e == "jpeg" && *t == "jpg" {
                    return false;
                }
                true
            })
            .collect(),
        e if TEXT_FORMATS.contains(&e) => vec!["txt", "md", "html", "pdf", "docx", "xlsx"],
        _ => vec!["txt", "pdf"],
    };
    list.into_iter().map(|s| s.to_string()).collect()
}

// ---------------------------------------------------------------------------
// Metin okuyucular
// ---------------------------------------------------------------------------

fn read_source_text(path: &Path) -> Result<String, String> {
    let ext = extension_of(&path.to_string_lossy());
    if ext == "xlsx" {
        return Ok(read_xlsx_table(path)?.to_text());
    }
    let bytes = fs::read(path).map_err(|e| crate::i18n::t(&format!("Dosya okunamadı: {}", e), &format!("File could not be read: {}", e)))?;
    match ext.as_str() {
        "pdf" => Ok(pdf_to_text(&bytes)),
        "docx" => docx_to_text(&bytes),
        "html" | "htm" => Ok(html_to_text(&String::from_utf8_lossy(&bytes))),
        _ => Ok(String::from_utf8_lossy(&bytes).to_string()),
    }
}

// ---------------------------------------------------------------------------
// PDF metin çıkarma
// ---------------------------------------------------------------------------

fn find_from(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= hay.len() || needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| p + from)
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    find_from(hay, needle, 0).is_some()
}

/// PDF içerik akışlarındaki metin parçalarını toplar. Gömülü özel kodlamalı
/// (subset) yazı tiplerinde karakterler bozuk çıkabilir; bu durum arayüzde
/// kullanıcıya bildirilir.
pub fn pdf_to_text(data: &[u8]) -> String {
    let mut out = String::new();
    let mut idx = 0usize;
    let mut streams = 0usize;

    while let Some(p) = find_from(data, b"stream", idx) {
        let mut start = p + 6;
        if data.get(start) == Some(&b'\r') {
            start += 1;
        }
        if data.get(start) == Some(&b'\n') {
            start += 1;
        }
        let end = find_from(data, b"endstream", start).unwrap_or(data.len());
        if end <= start {
            idx = p + 6;
            continue;
        }
        idx = (end + 9).min(data.len());

        let dict_start = p.saturating_sub(800);
        let dict = &data[dict_start..p];
        if contains(dict, b"/Image") || contains(dict, b"/DCTDecode") {
            continue;
        }

        let raw: Vec<u8>;
        let mut content: &[u8] = &data[start..end];
        if contains(dict, b"FlateDecode") {
            let mut dec = ZlibDecoder::new(content);
            let mut buf = Vec::new();
            if dec.read_to_end(&mut buf).is_err() || buf.is_empty() {
                continue;
            }
            raw = buf;
            content = &raw;
        }

        if !contains(content, b"BT") {
            continue;
        }
        let text = content_stream_text(content);
        if !text.trim().is_empty() {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(text.trim_end());
            streams += 1;
        }
    }

    if streams == 0 {
        return String::new();
    }
    out
}

/// İçerik akışındaki `Tj` / `TJ` / `'` / `"` operatörlerini yaklaşık olarak
/// çözümler; `Td`, `TD`, `T*` satır sonu üretir.
fn content_stream_text(s: &[u8]) -> String {
    let mut out = String::new();
    let mut line = String::new();
    let mut i = 0usize;
    let mut in_array = 0i32;

    while i < s.len() {
        match s[i] {
            b'(' => {
                let (txt, ni) = read_literal_string(s, i);
                line.push_str(&decode_pdf_bytes(&txt));
                i = ni;
            }
            b'<' if s.get(i + 1) != Some(&b'<') => {
                let mut j = i + 1;
                let mut hex = Vec::new();
                while j < s.len() && s[j] != b'>' {
                    let c = s[j];
                    if c.is_ascii_hexdigit() {
                        hex.push(c);
                    }
                    j += 1;
                }
                line.push_str(&decode_pdf_bytes(&hex_to_bytes(&hex)));
                i = (j + 1).min(s.len());
            }
            b'[' => {
                in_array += 1;
                i += 1;
            }
            b']' => {
                in_array = (in_array - 1).max(0);
                i += 1;
            }
            b'T' => {
                // Operatörler: Tj, TJ, Td, TD, T*, Tm, Tc, Tw, Tz, TL, Ts, Tr
                let rest = &s[i..];
                let op2 = rest.get(1).copied().unwrap_or(0);
                match op2 {
                    b'j' => {
                        i += 2;
                    }
                    b'J' => {
                        i += 2;
                    }
                    b'd' | b'D' => {
                        flush_line(&mut line, &mut out);
                        i += 2;
                    }
                    b'*' => {
                        flush_line(&mut line, &mut out);
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            b'\'' => {
                flush_line(&mut line, &mut out);
                i += 1;
            }
            b'"' => i += 1,
            b'-' | b'0'..=b'9' | b'.' => {
                // TJ dizisindeki negatif kaydırma: kelime arası boşluk.
                let mut j = i;
                let mut num = String::new();
                while j < s.len() && (s[j] == b'-' || s[j] == b'+' || s[j] == b'.' || s[j].is_ascii_digit()) {
                    num.push(s[j] as char);
                    j += 1;
                }
                if in_array > 0 {
                    if let Ok(v) = num.parse::<f32>() {
                        if v <= -100.0 && !line.ends_with(' ') {
                            line.push(' ');
                        }
                    }
                }
                i = j.max(i + 1);
            }
            _ => i += 1,
        }
    }
    flush_line(&mut line, &mut out);
    out
}

fn flush_line(line: &mut String, out: &mut String) {
    if !line.trim().is_empty() {
        out.push_str(line.trim_end());
        out.push('\n');
    }
    line.clear();
}

/// `(` ile başlayan PDF literal string'ini (kaçışları çözerek) okur.
fn read_literal_string(s: &[u8], start: usize) -> (Vec<u8>, usize) {
    let mut out = Vec::new();
    let mut i = start + 1;
    let mut depth = 1;
    while i < s.len() {
        match s[i] {
            b'\\' => {
                i += 1;
                if i >= s.len() {
                    break;
                }
                match s[i] {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'b' => out.push(0x08),
                    b'f' => out.push(0x0C),
                    b'(' | b')' | b'\\' => out.push(s[i]),
                    b'0'..=b'7' => {
                        let mut v = 0u32;
                        let mut k = 0;
                        while k < 3 && i < s.len() && (b'0'..=b'7').contains(&s[i]) {
                            v = v * 8 + (s[i] - b'0') as u32;
                            i += 1;
                            k += 1;
                        }
                        out.push(v as u8);
                        continue;
                    }
                    b'\n' => {}
                    b'\r' => {
                        if s.get(i + 1) == Some(&b'\n') {
                            i += 1;
                        }
                    }
                    other => out.push(other),
                }
                i += 1;
            }
            b'(' => {
                depth += 1;
                out.push(b'(');
                i += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return (out, i + 1);
                }
                out.push(b')');
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    (out, i)
}

fn hex_to_bytes(hex: &[u8]) -> Vec<u8> {
    let digits: Vec<u8> = hex
        .iter()
        .filter_map(|c| (*c as char).to_digit(16).map(|d| d as u8))
        .collect();
    digits
        .chunks(2)
        .map(|c| if c.len() == 2 { c[0] * 16 + c[1] } else { c[0] * 16 })
        .collect()
}

/// PDF metin baytlarını Unicode'a çevirir (cp1252 yaklaşımı).
fn decode_pdf_bytes(bytes: &[u8]) -> String {
    // UTF-16BE BOM ile yazılmış metinler.
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .chunks(2)
            .filter(|c| c.len() == 2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }

    let mut out = String::new();
    for b in bytes {
        let c = match *b {
            0x80 => '€',
            0x82 => '‚',
            0x83 => 'ƒ',
            0x84 => '„',
            0x85 => '…',
            0x86 => '†',
            0x87 => '‡',
            0x88 => 'ˆ',
            0x89 => '‰',
            0x8A => 'Š',
            0x8B => '‹',
            0x8C => 'Œ',
            0x8E => 'Ž',
            0x91 => '‘',
            0x92 => '’',
            0x93 => '“',
            0x94 => '”',
            0x95 => '•',
            0x96 => '–',
            0x97 => '—',
            0x98 => '˜',
            0x99 => '™',
            0x9A => 'š',
            0x9B => '›',
            0x9C => 'œ',
            0x9E => 'ž',
            0x9F => 'Ÿ',
            0x00..=0x1F => continue,
            other => other as char,
        };
        out.push(c);
    }
    out
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

/// DOCX (OOXML) oluşturur. Zip + minimal WordprocessingML yeterlidir.
fn write_docx_file(path: &Path, text: &str, title: &str) -> Result<u64, String> {
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    let file = fs::File::create(path).map_err(|e| crate::i18n::t(&format!("Hedef dosya oluşturulamadı: {}", e), &format!("Could not create the target file: {}", e)))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;

    let mut body = String::with_capacity(text.len() * 2);
    if !title.trim().is_empty() {
        body.push_str(&format!(
            "<w:p><w:pPr><w:pStyle w:val=\"Title\"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
            xml_escape(title)
        ));
    }
    for line in text.split('\n') {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            body.push_str("<w:p/>");
        } else {
            body.push_str(&format!(
                "<w:p><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
                xml_escape(trimmed)
            ));
        }
    }

    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>"#,
        body
    );

    let mut write_part = |name: &str, data: &[u8]| -> Result<(), String> {
        zip.start_file(name, opts)
            .map_err(|e| crate::i18n::t(&format!("DOCX yazılamadı ({}): {}", name, e), &format!("DOCX could not be written ({}): {}", name, e)))?;
        zip.write_all(data)
            .map_err(|e| crate::i18n::t(&format!("DOCX yazılamadı ({}): {}", name, e), &format!("DOCX could not be written ({}): {}", name, e)))
    };

    write_part("[Content_Types].xml", content_types.as_bytes())?;
    write_part("_rels/.rels", rels.as_bytes())?;
    write_part("word/document.xml", document.as_bytes())?;

    zip.finish().map_err(|e| crate::i18n::t(&format!("DOCX tamamlanamadı: {}", e), &format!("DOCX could not be completed: {}", e)))?;
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Ok(size)
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn docx_to_text(bytes: &[u8]) -> Result<String, String> {
    let reader = Cursor::new(bytes);
    let mut zip = zip::ZipArchive::new(reader).map_err(|e| crate::i18n::t(&format!("DOCX açılamadı: {}", e), &format!("DOCX could not be opened: {}", e)))?;
    let mut xml = String::new();
    zip.by_name("word/document.xml")
        .map_err(|_| crate::i18n::t("DOCX içinde word/document.xml bulunamadı.", "The DOCX does not contain word/document.xml.").to_string())?
        .read_to_string(&mut xml)
        .map_err(|e| crate::i18n::t(&format!("DOCX okunamadı: {}", e), &format!("DOCX could not be read: {}", e)))?;

    let mut out = String::new();
    let bytes = xml.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let end = match find_from(bytes, b">", i) {
                Some(e) => e,
                None => break,
            };
            let tag = String::from_utf8_lossy(&bytes[i..=end]).to_string();
            // Etiket adı: ad alanı öneki (`w:`) atılır → "t", "p", "tab" …
            let raw_name = tag
                .trim_start_matches('<')
                .trim_start_matches('/')
                .split(|c: char| c.is_whitespace() || c == '>' || c == '/')
                .next()
                .unwrap_or("");
            let name = raw_name.rsplit(':').next().unwrap_or("").to_string();

            if name == "t" && !tag.starts_with("</") {
                // Metin: bir sonraki </w:t> etiketine kadar.
                let text_end = find_from(bytes, b"</w:t>", end).unwrap_or(bytes.len());
                out.push_str(&xml_unescape(&String::from_utf8_lossy(&bytes[end + 1..text_end])));
                i = (text_end + 6).min(bytes.len());
                continue;
            }
            if name == "p" || name == "tr" {
                if !out.is_empty() && !out.ends_with('\n') {
                    out.push('\n');
                }
            } else if name == "tab" && !tag.starts_with("</") {
                out.push('\t');
            } else if (name == "br" || name == "cr") && !tag.starts_with("</") {
                out.push('\n');
            }
            i = end + 1;
        } else {
            i += 1;
        }
    }

    Ok(out.replace("\r", "").trim_end().to_string())
}

// ---------------------------------------------------------------------------
// HTML / Markdown
// ---------------------------------------------------------------------------

fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut i = 0usize;
    let mut skip_tag: Option<String> = None;

    while i < html.len() {
        if html.as_bytes()[i] == b'<' {
            if let Some(end) = html[i..].find('>') {
                let tag = &html[i + 1..i + end];
                let closing = tag.starts_with('/');
                let name = tag
                    .trim_start_matches('/')
                    .split(|c: char| c.is_whitespace() || c == '>')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();

                if let Some(skipping) = &skip_tag {
                    if *skipping == name && closing {
                        skip_tag = None;
                    }
                } else if (name == "script" || name == "style") && !closing {
                    skip_tag = Some(name.clone());
                } else if matches!(
                    name.as_str(),
                    "br" | "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "section" | "article"
                ) {
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                    if name == "li" {
                        out.push('•');
                        out.push(' ');
                    }
                } else if name == "td" || name == "th" {
                    out.push('\t');
                }
                i += end + 1;
                continue;
            }
        }
        if skip_tag.is_none() {
            out.push(html[i..].chars().next().unwrap_or(' '));
            i += html[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        } else {
            i += html[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        }
    }

    let text = xml_unescape(&out);
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    let mut cleaned: Vec<String> = Vec::new();
    for l in lines {
        if l.is_empty() && cleaned.last().map(|p| p.is_empty()).unwrap_or(true) {
            continue;
        }
        cleaned.push(l);
    }
    cleaned.join("\n").trim().to_string()
}

fn md_to_html(md: &str) -> String {
    let mut html = String::new();
    let mut in_code = false;
    let mut in_list = false;
    let mut para: Vec<String> = Vec::new();

    let flush_para = |para: &mut Vec<String>, html: &mut String| {
        if !para.is_empty() {
            html.push_str("<p>");
            html.push_str(&inline_md(&para.join(" ")));
            html.push_str("</p>\n");
            para.clear();
        }
    };

    for raw in md.lines() {
        let line = raw.trim_end();
        if line.trim_start().starts_with("```") {
            if in_code {
                html.push_str("</code></pre>\n");
                in_code = false;
            } else {
                flush_para(&mut para, &mut html);
                html.push_str("<pre><code>");
                in_code = true;
            }
            continue;
        }
        if in_code {
            html.push_str(&xml_escape(line));
            html.push('\n');
            continue;
        }
        if line.trim().is_empty() {
            flush_para(&mut para, &mut html);
            if in_list {
                html.push_str("</ul>\n");
                in_list = false;
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("# ") {
            flush_para(&mut para, &mut html);
            html.push_str(&format!("<h1>{}</h1>\n", inline_md(rest)));
            continue;
        }
        if let Some(rest) = line.strip_prefix("## ") {
            flush_para(&mut para, &mut html);
            html.push_str(&format!("<h2>{}</h2>\n", inline_md(rest)));
            continue;
        }
        if let Some(rest) = line.strip_prefix("### ") {
            flush_para(&mut para, &mut html);
            html.push_str(&format!("<h3>{}</h3>\n", inline_md(rest)));
            continue;
        }
        if line.starts_with("- ") || line.starts_with("* ") {
            flush_para(&mut para, &mut html);
            if !in_list {
                html.push_str("<ul>\n");
                in_list = true;
            }
            html.push_str(&format!("<li>{}</li>\n", inline_md(&line[2..])));
            continue;
        }
        if in_list {
            html.push_str("</ul>\n");
            in_list = false;
        }
        para.push(line.trim().to_string());
    }
    flush_para(&mut para, &mut html);
    if in_list {
        html.push_str("</ul>\n");
    }
    if in_code {
        html.push_str("</code></pre>\n");
    }
    html
}

fn inline_md(s: &str) -> String {
    let escaped = xml_escape(s);
    let mut out = String::with_capacity(escaped.len());
    let chars: Vec<char> = escaped.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        // **kalın**
        if chars[i] == '*' && chars.get(i + 1) == Some(&'*') {
            if let Some(close) = find_sub(&chars, i + 2, &['*', '*']) {
                out.push_str("<strong>");
                out.extend(&chars[i + 2..close]);
                out.push_str("</strong>");
                i = close + 2;
                continue;
            }
        }
        // `kod`
        if chars[i] == '`' {
            if let Some(close) = chars[i + 1..].iter().position(|c| *c == '`') {
                out.push_str("<code>");
                out.extend(&chars[i + 1..i + 1 + close]);
                out.push_str("</code>");
                i = i + close + 2;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn find_sub(chars: &[char], from: usize, needle: &[char]) -> Option<usize> {
    if chars.len() < needle.len() {
        return None;
    }
    (from..chars.len() - needle.len() + 1).find(|i| chars[*i..*i + needle.len()] == *needle)
}

fn write_html_file(path: &Path, text: &str, title: &str, is_markdown: bool) -> Result<u64, String> {
    let body = if is_markdown {
        md_to_html(text)
    } else {
        let mut s = String::new();
        for line in text.lines() {
            if line.trim().is_empty() {
                s.push_str("<p>&nbsp;</p>\n");
            } else {
                s.push_str(&format!("<p>{}</p>\n", xml_escape(line)));
            }
        }
        s
    };
    let html = format!(
        "<!doctype html>\n<html><head><meta charset=\"utf-8\"><title>{}</title>\n<style>body{{font-family:Segoe UI,Arial,sans-serif;max-width:820px;margin:40px auto;padding:0 18px;line-height:1.6;color:#26242c}} pre{{background:#f4f1ec;padding:12px;border-radius:8px;overflow:auto}}</style></head>\n<body>\n{}\n</body></html>\n",
        xml_escape(title),
        body
    );
    fs::write(path, html).map_err(|e| crate::i18n::t(&format!("HTML yazılamadı: {}", e), &format!("HTML could not be written: {}", e)))?;
    Ok(fs::metadata(path).map(|m| m.len()).unwrap_or(0))
}

// ---------------------------------------------------------------------------
// PDF üretici (gömülü yazı tipi yok, Helvetica + WinAnsi)
// ---------------------------------------------------------------------------

#[derive(Default)]
struct PdfBuilder {
    objects: Vec<Vec<u8>>,
}

impl PdfBuilder {
    fn add(&mut self, body: Vec<u8>) -> usize {
        self.objects.push(body);
        self.objects.len()
    }

    fn reserve(&mut self) -> usize {
        self.add(Vec::new())
    }

    fn set(&mut self, id: usize, body: Vec<u8>) {
        if id >= 1 && id <= self.objects.len() {
            self.objects[id - 1] = body;
        }
    }

    fn finish(self) -> Vec<u8> {
        let mut out: Vec<u8> = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
        let mut offsets = Vec::with_capacity(self.objects.len());
        for (i, obj) in self.objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
            out.extend_from_slice(obj);
            out.extend_from_slice(b"\nendobj\n");
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n", self.objects.len() + 1).as_bytes());
        out.extend_from_slice(b"0000000000 65535 f \n");
        for off in &offsets {
            out.extend_from_slice(format!("{:010} 00000 n \n", off).as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
                self.objects.len() + 1,
                xref
            )
            .as_bytes(),
        );
        out
    }
}

/// WinAnsi (cp1252) bayt karşılığı; kapsam dışı karakterler sadeleştirilir.
fn to_winansi(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for ch in s.chars() {
        let mapped = match ch {
            'ı' => 'i',
            'İ' => 'I',
            'ş' => 's',
            'Ş' => 'S',
            'ğ' => 'g',
            'Ğ' => 'G',
            '‘' | '’' => '\'',
            '“' | '”' => '"',
            '•' => '-',
            '–' | '—' => '-',
            '…' => '.',
            '\u{00A0}' => ' ',
            other => other,
        };
        let cp = mapped as u32;
        let byte = match cp {
            0x20..=0x7E | 0xA0..=0xFF => cp as u8,
            0x80..=0x9F => cp as u8, // cp1252 boşluğu; birkaç özel karakter
            0x2018 => 0x91,
            0x2019 => 0x92,
            0x201C => 0x93,
            0x201D => 0x94,
            0x2022 => 0x95,
            0x2013 => 0x96,
            0x2014 => 0x97,
            0x20AC => 0x80,
            _ => b'?',
        };
        out.push(byte);
    }
    out
}

fn pdf_escape(s: &str) -> Vec<u8> {
    let bytes = to_winansi(s);
    let mut out = Vec::with_capacity(bytes.len() + 8);
    for b in bytes {
        match b {
            b'(' | b')' | b'\\' => {
                out.push(b'\\');
                out.push(b);
            }
            0x0A => out.extend_from_slice(b"\\n"),
            0x0D => out.extend_from_slice(b"\\r"),
            0x09 => out.extend_from_slice(b"\\t"),
            other => out.push(other),
        }
    }
    out
}

fn wrap_text(text: &str, max_chars: usize) -> Vec<String> {
    let mut lines = Vec::new();
    for raw in text.split('\n') {
        let line = raw.trim_end_matches('\r');
        if line.chars().count() <= max_chars {
            lines.push(line.to_string());
            continue;
        }
        let mut current = String::new();
        for word in line.split(' ') {
            if current.chars().count() + word.chars().count() + 1 > max_chars && !current.is_empty() {
                lines.push(current.clone());
                current.clear();
            }
            if !current.is_empty() {
                current.push(' ');
            }
            if word.chars().count() > max_chars {
                // Çok uzun kelime (ör. yol): karakter bazında böl.
                for chunk in word.chars().collect::<Vec<_>>().chunks(max_chars) {
                    lines.push(chunk.iter().collect());
                }
                current.clear();
                continue;
            }
            current.push_str(word);
        }
        if !current.is_empty() {
            lines.push(current);
        }
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

/// Metni A4 sayfalara bölerek PDF üretir (`lines_per_page` ≈ 46).
pub fn build_text_pdf(text: &str, title: &str) -> Vec<u8> {
    let mut b = PdfBuilder::default();
    let catalog = b.reserve();
    let pages_id = b.reserve();
    let font = b.add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_vec());
    let font_bold =
        b.add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>".to_vec());

    let mut body = String::new();
    if !title.trim().is_empty() {
        body.push_str(title.trim());
        body.push_str("\n\n");
    }
    body.push_str(text);
    let wrapped = wrap_text(&body, 92);
    let per_page = 46usize;

    let mut kids: Vec<String> = Vec::new();
    let pages: Vec<&[String]> = wrapped.chunks(per_page).collect();
    for page_lines in pages {
        let mut content: Vec<u8> = b"BT /F1 11 Tf 15 TL 56 786 Td\n".to_vec();
        for line in page_lines {
            content.push(b'(');
            content.extend_from_slice(&pdf_escape(line));
            content.extend_from_slice(b") Tj T*\n");
        }
        content.extend_from_slice(b"ET");

        let mut body = format!("<< /Length {} >>\nstream\n", content.len()).into_bytes();
        body.extend_from_slice(&content);
        body.extend_from_slice(b"\nendstream");
        let cid = b.add(body);
        let pid = b.add(
            format!(
                "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 {} 0 R /F2 {} 0 R >> >> /Contents {} 0 R >>",
                pages_id, font, font_bold, cid
            )
            .into_bytes(),
        );
        kids.push(format!("{} 0 R", pid));
    }

    b.set(
        pages_id,
        format!("<< /Type /Pages /Count {} /Kids [{}] >>", kids.len(), kids.join(" ")).into_bytes(),
    );
    b.set(catalog, format!("<< /Type /Catalog /Pages {} 0 R >>", pages_id).into_bytes());
    b.finish()
}

fn write_pdf_file(path: &Path, text: &str, title: &str) -> Result<u64, String> {
    let bytes = build_text_pdf(text, title);
    fs::write(path, &bytes).map_err(|e| crate::i18n::t(&format!("PDF yazılamadı: {}", e), &format!("PDF could not be written: {}", e)))?;
    Ok(bytes.len() as u64)
}

/// Görselleri tek sayfalık PDF'e gömer (JPEG kodlaması ile).
fn write_image_pdf(path: &Path, source: &Path, title: &str) -> Result<u64, String> {
    let img = image::ImageReader::open(source)
        .map_err(|e| crate::i18n::t(&format!("Resim açılamadı: {}", e), &format!("Image could not be opened: {}", e)))?
        .with_guessed_format()
        .map_err(|e| crate::i18n::t(&format!("Resim biçimi okunamadı: {}", e), &format!("Image format could not be read: {}", e)))?
        .decode()
        .map_err(|e| crate::i18n::t(&format!("Resim çözülemedi: {}", e), &format!("Image could not be solved: {}", e)))?;

    let mut jpeg: Vec<u8> = Vec::new();
    img.write_to(&mut Cursor::new(&mut jpeg), image::ImageFormat::Jpeg)
        .map_err(|e| crate::i18n::t(&format!("Resim JPEG'e dönüştürülemedi: {}", e), &format!("Image could not be converted to JPEG: {}", e)))?;

    let (w, h) = (img.width() as f32, img.height() as f32);
    if w <= 0.0 || h <= 0.0 {
        return Err(crate::i18n::t("Resim boyutu okunamadı.", "Image size could not be read.").to_string());
    }
    // A4 (595×842) içine kenar boşluklarıyla sığdır.
    let max_w = 595.0 - 2.0 * 36.0;
    let max_h = 842.0 - 2.0 * 36.0;
    let scale = (max_w / w).min(max_h / h);
    let draw_w = w * scale;
    let draw_h = h * scale;
    let x = (595.0 - draw_w) / 2.0;
    let y = (842.0 - draw_h) / 2.0;

    let mut b = PdfBuilder::default();
    let catalog = b.reserve();
    let pages_id = b.reserve();
    let image_id = b.add(
        format!(
            "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
            img.width(),
            img.height(),
            jpeg.len()
        )
        .into_bytes(),
    );
    // Görsel akışını ayrı nesne gövdesi olarak ekle (ikili veri).
    let mut img_body = b.objects[image_id - 1].clone();
    img_body.extend_from_slice(&jpeg);
    img_body.extend_from_slice(b"\nendstream");
    b.set(image_id, img_body);

    let content = format!("q {:.2} 0 0 {:.2} {:.2} {:.2} cm /Im1 Do Q", draw_w, draw_h, x, y);
    let cid = b.add(
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            content
        )
        .into_bytes(),
    );
    let pid = b.add(
        format!(
            "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 {} 0 R >> >> /Contents {} 0 R >>",
            pages_id, image_id, cid
        )
        .into_bytes(),
    );
    b.set(
        pages_id,
        format!("<< /Type /Pages /Count 1 /Kids [{} 0 R] >>", pid).into_bytes(),
    );
    b.set(catalog, format!("<< /Type /Catalog /Pages {} 0 R >>", pages_id).into_bytes());
    let _ = title;

    let bytes = b.finish();
    fs::write(path, &bytes).map_err(|e| crate::i18n::t(&format!("PDF yazılamadı: {}", e), &format!("PDF could not be written: {}", e)))?;
    Ok(bytes.len() as u64)
}

// ---------------------------------------------------------------------------
// Görsel ↔ görsel (PNG / JPG / WEBP / BMP / GIF)
// ---------------------------------------------------------------------------

/// JPEG çıktıda şeffaflık sorun yaratır; alfa kanalını beyaz zemine harmanlar.
fn flatten_alpha_to_white(img: image::DynamicImage) -> image::DynamicImage {
    if !img.color().has_alpha() {
        return img;
    }
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = image::RgbImage::new(w, h);
    for (x, y, p) in rgba.enumerate_pixels() {
        let a = p[3] as u32;
        let blend = |fg: u8| ((fg as u32 * a + 255 * (255 - a)) / 255) as u8;
        out.put_pixel(x, y, image::Rgb([blend(p[0]), blend(p[1]), blend(p[2])]));
    }
    image::DynamicImage::ImageRgb8(out)
}

fn image_target_format(target: &str) -> Option<image::ImageFormat> {
    match target {
        "png" => Some(image::ImageFormat::Png),
        "jpg" | "jpeg" => Some(image::ImageFormat::Jpeg),
        "webp" => Some(image::ImageFormat::WebP),
        "bmp" => Some(image::ImageFormat::Bmp),
        "gif" => Some(image::ImageFormat::Gif),
        _ => None,
    }
}

/// Görseli hedef biçime yeniden kodlar.
fn convert_image_file(output: &Path, input: &Path, target: &str) -> Result<u64, String> {
    let img = image::ImageReader::open(input)
        .map_err(|e| crate::i18n::t(&format!("Resim açılamadı: {}", e), &format!("Image could not be opened: {}", e)))?
        .with_guessed_format()
        .map_err(|e| crate::i18n::t(&format!("Resim biçimi okunamadı: {}", e), &format!("Image format could not be read: {}", e)))?
        .decode()
        .map_err(|e| crate::i18n::t(&format!("Resim çözülemedi: {}", e), &format!("Image could not be solved: {}", e)))?;

    let fmt = image_target_format(target).ok_or_else(|| crate::i18n::t(&format!("Bilinmeyen görsel biçimi: {}", target), &format!("Unknown image format: {}", target)))?;

    if fmt == image::ImageFormat::Jpeg {
        let img = flatten_alpha_to_white(img);
        img.save_with_format(output, fmt)
            .map_err(|e| crate::i18n::t(&format!("JPEG yazılamadı: {}", e), &format!("JPEG could not be written: {}", e)))?;
    } else if fmt == image::ImageFormat::WebP {
        // image::DynamicImage::save WebP'yi desteklemediği için kayıpsız
        // kodlayıcıyı doğrudan kullanır.
        let file = fs::File::create(output).map_err(|e| crate::i18n::t(&format!("Hedef dosya oluşturulamadı: {}", e), &format!("Could not create the target file: {}", e)))?;
        let mut writer = std::io::BufWriter::new(file);
        let rgba = img.to_rgba8();
        let enc = image::codecs::webp::WebPEncoder::new_lossless(&mut writer);
        use image::ImageEncoder;
        enc.write_image(
            rgba.as_raw(),
            rgba.width(),
            rgba.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| crate::i18n::t(&format!("WebP yazılamadı: {}", e), &format!("WebP could not be written: {}", e)))?;
        std::mem::drop(writer);
    } else {
        img.save_with_format(output, fmt)
            .map_err(|e| crate::i18n::t(&format!("Resim yazılamadı: {}", e), &format!("Image could not be written: {}", e)))?;
    }

    fs::metadata(output).map(|m| m.len()).map_err(|e| crate::i18n::t(&format!("Çıktı okunamadı: {}", e), &format!("Output could not be read: {}", e)))
}

// ---------------------------------------------------------------------------
// CSV ↔ JSON
// ---------------------------------------------------------------------------

fn csv_to_json_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .from_path(path)
        .map_err(|e| crate::i18n::t(&format!("CSV açılamadı: {}", e), &format!("CSV could not be opened: {}", e)))?;
    let headers = rdr
        .headers()
        .map_err(|e| crate::i18n::t(&format!("CSV başlıkları okunamadı: {}", e), &format!("CSV headers could not be read: {}", e)))?
        .clone();
    let mut rows = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|e| crate::i18n::t(&format!("CSV satırı okunamadı: {}", e), &format!("CSV row could not be read: {}", e)))?;
        let mut obj = serde_json::Map::new();
        for (i, field) in rec.iter().enumerate() {
            let key = headers.get(i).unwrap_or("kolon").to_string();
            obj.insert(key, serde_json::Value::String(field.to_string()));
        }
        rows.push(serde_json::Value::Object(obj));
    }
    serde_json::to_vec_pretty(&serde_json::Value::Array(rows)).map_err(|e| e.to_string())
}

fn json_to_csv_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let text = fs::read_to_string(path).map_err(|e| crate::i18n::t(&format!("JSON okunamadı: {}", e), &format!("JSON could not be read: {}", e)))?;
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| crate::i18n::t(&format!("Geçersiz JSON: {}", e), &format!("Invalid JSON: {}", e)))?;
    let rows: Vec<serde_json::Value> = match value {
        serde_json::Value::Array(items) => items,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => return Err(crate::i18n::t("CSV'ye çevirmek için JSON bir dizi veya nesne olmalı.", "JSON must be an array or an object to convert to CSV.").to_string()),
    };

    let mut keys: Vec<String> = Vec::new();
    for row in &rows {
        if let serde_json::Value::Object(map) = row {
            for k in map.keys() {
                if !keys.contains(k) {
                    keys.push(k.clone());
                }
            }
        }
    }
    if keys.is_empty() {
        return Err(crate::i18n::t("JSON içinde nesne alanı bulunamadı.", "No object field found inside the JSON.").to_string());
    }

    let mut wtr = csv::WriterBuilder::new().from_writer(Vec::new());
    wtr.write_record(&keys).map_err(|e| e.to_string())?;
    for row in &rows {
        let mut record: Vec<String> = Vec::with_capacity(keys.len());
        for k in &keys {
            let v = row.get(k).cloned().unwrap_or(serde_json::Value::Null);
            record.push(match v {
                serde_json::Value::String(s) => s,
                serde_json::Value::Null => String::new(),
                other => other.to_string(),
            });
        }
        wtr.write_record(&record).map_err(|e| e.to_string())?;
    }
    wtr.flush().map_err(|e| e.to_string())?;
    wtr.into_inner().map_err(|e| crate::i18n::t(&format!("CSV oluşturulamadı: {}", e), &format!("CSV could not be created: {}", e)))
}

// ---------------------------------------------------------------------------
// Tablo modeli: CSV / JSON / XLSX ortak ara biçimi
// ---------------------------------------------------------------------------

/// Satır-sütun tablosu. CSV, JSON ve Excel dönüşümlerinin tamamı bu ara
/// modelden geçer; böylece her biçim için tek okuyucu ve tek yazıcı yeter.
struct TableData {
    headers: Vec<String>,
    rows: Vec<Vec<String>>,
}

impl TableData {
    fn to_csv(&self) -> Result<Vec<u8>, String> {
        let mut wtr = csv::WriterBuilder::new().from_writer(Vec::new());
        wtr.write_record(&self.headers).map_err(|e| e.to_string())?;
        for row in &self.rows {
            wtr.write_record(row).map_err(|e| e.to_string())?;
        }
        wtr.flush().map_err(|e| e.to_string())?;
        wtr.into_inner().map_err(|e| crate::i18n::t(&format!("CSV oluşturulamadı: {}", e), &format!("CSV could not be created: {}", e)))
    }

    fn to_json(&self) -> Result<Vec<u8>, String> {
        let mut items: Vec<serde_json::Value> = Vec::with_capacity(self.rows.len());
        for row in &self.rows {
            let mut obj = serde_json::Map::new();
            for (i, key) in self.headers.iter().enumerate() {
                let value = row.get(i).cloned().unwrap_or_default();
                obj.insert(key.clone(), serde_json::Value::String(value));
            }
            items.push(serde_json::Value::Object(obj));
        }
        serde_json::to_vec_pretty(&serde_json::Value::Array(items)).map_err(|e| e.to_string())
    }

    /// Markdown tablosu; hücre içi `|` ve satır sonları kaçırılır.
    fn to_markdown(&self) -> String {
        fn cell(s: &str) -> String {
            s.replace('|', "\\|").replace(['\r', '\n'], " ").trim().to_string()
        }
        let mut out = String::new();
        out.push_str("| ");
        out.push_str(&self.headers.iter().map(|h| cell(h)).collect::<Vec<_>>().join(" | "));
        out.push_str(" |\n|");
        for _ in &self.headers {
            out.push_str(" --- |");
        }
        out.push('\n');
        for row in &self.rows {
            out.push_str("| ");
            let cells: Vec<String> = (0..self.headers.len())
                .map(|i| cell(row.get(i).map(|s| s.as_str()).unwrap_or("")))
                .collect();
            out.push_str(&cells.join(" | "));
            out.push_str(" |\n");
        }
        out
    }

    /// Düz metin (sekme ayraçlı) — PDF/DOCX çıktıları için.
    fn to_text(&self) -> String {
        let mut out = String::new();
        out.push_str(&self.headers.join("\t"));
        out.push('\n');
        for row in &self.rows {
            out.push_str(&row.join("\t"));
            out.push('\n');
        }
        out
    }
}

fn csv_table(path: &Path) -> Result<TableData, String> {
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .from_path(path)
        .map_err(|e| crate::i18n::t(&format!("CSV açılamadı: {}", e), &format!("CSV could not be opened: {}", e)))?;
    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| crate::i18n::t(&format!("CSV başlıkları okunamadı: {}", e), &format!("CSV headers could not be read: {}", e)))?
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut rows = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|e| crate::i18n::t(&format!("CSV satırı okunamadı: {}", e), &format!("CSV row could not be read: {}", e)))?;
        rows.push(rec.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    }
    Ok(TableData { headers, rows })
}

fn json_table(path: &Path) -> Result<TableData, String> {
    let text = fs::read_to_string(path).map_err(|e| crate::i18n::t(&format!("JSON okunamadı: {}", e), &format!("JSON could not be read: {}", e)))?;
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| crate::i18n::t(&format!("Geçersiz JSON: {}", e), &format!("Invalid JSON: {}", e)))?;
    let items: Vec<serde_json::Value> = match value {
        serde_json::Value::Array(items) => items,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => return Err(crate::i18n::t("Tablo üretmek için JSON bir dizi veya nesne olmalı.", "JSON must be an array or an object to produce a table.").to_string()),
    };
    let mut headers: Vec<String> = Vec::new();
    for row in &items {
        if let serde_json::Value::Object(map) = row {
            for k in map.keys() {
                if !headers.contains(k) {
                    headers.push(k.clone());
                }
            }
        }
    }
    if headers.is_empty() {
        return Err(crate::i18n::t("JSON içinde nesne alanı bulunamadı.", "No object field found inside the JSON.").to_string());
    }
    let mut rows: Vec<Vec<String>> = Vec::with_capacity(items.len());
    for row in &items {
        rows.push(
            headers
                .iter()
                .map(|k| match row.get(k) {
                    None | Some(serde_json::Value::Null) => String::new(),
                    Some(serde_json::Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                })
                .collect(),
        );
    }
    Ok(TableData { headers, rows })
}

/// Düz metinden tablo: sekmeyle ayrılmış satırlar; yoksa virgül; o da yoksa
/// her satır tek hücre olur.
fn text_table(text: &str) -> TableData {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return TableData { headers: vec!["Metin".to_string()], rows: Vec::new() };
    }
    let sep = if lines[0].contains('\t') {
        '\t'
    } else if lines[0].contains(';') {
        ';'
    } else {
        ','
    };
    let split = |l: &str| -> Vec<String> {
        if sep == ',' && !l.contains(',') {
            return vec![l.trim().to_string()];
        }
        l.split(sep).map(|s| s.trim().to_string()).collect()
    };
    let headers = if lines.len() > 1 { split(lines[0]) } else { vec!["Metin".to_string()] };
    let body_lines = if lines.len() > 1 { &lines[1..] } else { &lines[..] };
    let rows = body_lines.iter().map(|l| split(l)).collect();
    TableData { headers, rows }
}

fn read_table_any(path: &Path, ext: &str) -> Result<TableData, String> {
    match ext {
        "csv" => csv_table(path),
        "json" => json_table(path),
        "xlsx" => read_xlsx_table(path),
        _ => {
            let text = fs::read_to_string(path).map_err(|e| crate::i18n::t(&format!("Dosya okunamadı: {}", e), &format!("File could not be read: {}", e)))?;
            Ok(text_table(&text))
        }
    }
}

// ---------------------------------------------------------------------------
// XLSX (Excel) okuyucu / yazıcı — zip + minimal OOXML
// ---------------------------------------------------------------------------

/// XML varlıklarını (sayısal olanlar dahil) çözer.
fn xml_decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(p) = rest.find('&') {
        out.push_str(&rest[..p]);
        let tail = &rest[p..];
        let end = match tail.find(';') {
            Some(e) => e,
            None => {
                out.push_str(tail);
                return out;
            }
        };
        let entity = &tail[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
            }
            _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match decoded {
            Some(c) => out.push(c),
            None => out.push_str(&tail[..=end]),
        }
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

/// `<t>` parçalarını birleştirir (zengin metin parçaları dahil).
fn text_runs(xml: &str) -> String {
    let mut out = String::new();
    let mut i = 0usize;
    while let Some(rel) = xml[i..].find("<t") {
        let start = i + rel;
        let open_end = match xml[start..].find('>') {
            Some(g) => start + g + 1,
            None => break,
        };
        if xml[start..open_end].ends_with("/>") {
            i = open_end;
            continue;
        }
        match xml[open_end..].find("</t>") {
            Some(c) => {
                out.push_str(&xml_decode_entities(&xml[open_end..open_end + c]));
                i = open_end + c + 4;
            }
            None => break,
        }
    }
    out
}

fn parse_shared_strings(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while let Some(rel) = xml[i..].find("<si") {
        let start = i + rel;
        let open_end = match xml[start..].find('>') {
            Some(g) => start + g + 1,
            None => break,
        };
        if xml[start..open_end].ends_with("/>") {
            out.push(String::new());
            i = open_end;
            continue;
        }
        match xml[open_end..].find("</si>") {
            Some(c) => {
                out.push(text_runs(&xml[open_end..open_end + c]));
                i = open_end + c + 5;
            }
            None => break,
        }
    }
    out
}

/// Açılış etiketinden nitelik değeri okur (`<c r="B2" t="s">` → `r` için `B2`).
fn tag_attr(tag: &str, name: &str) -> Option<String> {
    let pat = format!("{}=", name);
    let idx = tag.find(&pat)?;
    let rest = &tag[idx + pat.len()..];
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let body = &rest[1..];
    let end = body.find(quote)?;
    Some(body[..end].to_string())
}

/// `AB12` → 27 (0 tabanlı sütun indeksi).
fn column_index(addr: &str) -> usize {
    let mut idx = 0usize;
    for ch in addr.chars() {
        if ch.is_ascii_alphabetic() {
            idx = idx * 26 + (ch.to_ascii_uppercase() as usize - 'A' as usize + 1);
        } else {
            break;
        }
    }
    idx.saturating_sub(1)
}

/// 0 → A, 25 → Z, 26 → AA.
fn column_letter(mut idx: usize) -> String {
    let mut out = String::new();
    loop {
        out.insert(0, (b'A' + (idx % 26) as u8) as char);
        if idx < 26 {
            break;
        }
        idx = idx / 26 - 1;
    }
    out
}

fn cell_value(inner: &str, kind: &str, shared: &[String]) -> String {
    if kind == "s" {
        if let Some(v) = inner.find("<v>") {
            let rest = &inner[v + 3..];
            if let Some(end) = rest.find("</v>") {
                if let Ok(i) = rest[..end].trim().parse::<usize>() {
                    return shared.get(i).cloned().unwrap_or_default();
                }
            }
        }
        return String::new();
    }
    if kind == "inlineStr" || kind == "str" {
        return text_runs(inner);
    }
    if let Some(v) = inner.find("<v>") {
        let rest = &inner[v + 3..];
        if let Some(end) = rest.find("</v>") {
            return xml_decode_entities(rest[..end].trim());
        }
    }
    text_runs(inner)
}

fn parse_row(body: &str, shared: &[String]) -> Vec<String> {
    let mut cells: Vec<(usize, String)> = Vec::new();
    let mut i = 0usize;
    while let Some(rel) = body[i..].find("<c") {
        let start = i + rel;
        let open_end = match body[start..].find('>') {
            Some(g) => start + g + 1,
            None => break,
        };
        let tag = &body[start..open_end];
        let col = tag_attr(tag, "r").map(|r| column_index(&r)).unwrap_or(cells.len());
        let kind = tag_attr(tag, "t").unwrap_or_default();
        let (value, next) = if tag.ends_with("/>") {
            (String::new(), open_end)
        } else {
            match body[open_end..].find("</c>") {
                Some(c) => (cell_value(&body[open_end..open_end + c], &kind, shared), open_end + c + 4),
                None => (String::new(), body.len()),
            }
        };
        cells.push((col, value));
        i = next;
    }
    let width = cells.iter().map(|(c, _)| *c + 1).max().unwrap_or(0);
    let mut row = vec![String::new(); width];
    for (c, v) in cells {
        if c < row.len() {
            row[c] = v;
        }
    }
    row
}

fn parse_sheet(xml: &str, shared: &[String]) -> Result<TableData, String> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut pos = 0usize;
    while let Some(rel) = xml[pos..].find("<row") {
        let start = pos + rel;
        let open_end = match xml[start..].find('>') {
            Some(g) => start + g + 1,
            None => break,
        };
        if xml[start..open_end].ends_with("/>") {
            rows.push(Vec::new());
            pos = open_end;
            continue;
        }
        match xml[open_end..].find("</row>") {
            Some(c) => {
                rows.push(parse_row(&xml[open_end..open_end + c], shared));
                pos = open_end + c + 6;
            }
            None => break,
        }
    }
    if rows.is_empty() {
        return Err(crate::i18n::t("Excel sayfasında veri bulunamadı.", "No data found on the Excel sheet.").to_string());
    }
    let width = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    let mut headers: Vec<String> = rows[0].clone();
    headers.resize(width, String::new());
    for (i, h) in headers.iter_mut().enumerate() {
        if h.trim().is_empty() {
            *h = format!("Kolon {}", i + 1);
        }
    }
    let mut body: Vec<Vec<String>> = Vec::new();
    for mut row in rows.into_iter().skip(1) {
        row.resize(width, String::new());
        body.push(row);
    }
    Ok(TableData { headers, rows: body })
}

fn read_xlsx_table(path: &Path) -> Result<TableData, String> {
    let file = fs::File::open(path).map_err(|e| crate::i18n::t(&format!("Excel dosyası açılamadı: {}", e), &format!("Excel file could not be opened: {}", e)))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| crate::i18n::t(&format!("Excel (XLSX) arşivi okunamadı: {}", e), &format!("Excel (XLSX) archive could not be read: {}", e)))?;

    let mut names: Vec<String> = Vec::new();
    for i in 0..zip.len() {
        if let Ok(f) = zip.by_index(i) {
            names.push(f.name().to_string());
        }
    }

    let mut shared_xml = String::new();
    if names.iter().any(|n| n == "xl/sharedStrings.xml") {
        let mut f = zip.by_name("xl/sharedStrings.xml").map_err(|e| e.to_string())?;
        f.read_to_string(&mut shared_xml)
            .map_err(|e| crate::i18n::t(&format!("Excel metin tablosu okunamadı: {}", e), &format!("Excel text table could not be read: {}", e)))?;
    }
    let shared = parse_shared_strings(&shared_xml);

    let mut sheets: Vec<&String> = names.iter().filter(|n| n.starts_with("xl/worksheets/sheet")).collect();
    sheets.sort();
    let target = sheets
        .first()
        .ok_or_else(|| crate::i18n::t("Excel dosyasında çalışma sayfası bulunamadı.", "No worksheet found in the Excel file.").to_string())?
        .to_string();

    let mut sheet_xml = String::new();
    {
        let mut f = zip.by_name(&target).map_err(|e| e.to_string())?;
        f.read_to_string(&mut sheet_xml)
            .map_err(|e| crate::i18n::t(&format!("Excel sayfası okunamadı: {}", e), &format!("Excel sheet could not be read: {}", e)))?;
    }
    parse_sheet(&sheet_xml, &shared)
}

/// Hücre sayı olarak yazılabiliyorsa Excel'de sayı kalır (metin olmaz).
fn numeric_cell(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() || t.len() > 15 {
        return None;
    }
    if !t.chars().all(|c| c.is_ascii_digit() || c == '.' || c == '-') {
        return None;
    }
    if t.starts_with('0') && t.len() > 1 && !t.starts_with("0.") {
        return None;
    }
    t.parse::<f64>().ok().map(|_| t.to_string())
}

/// Minimal OOXML çalışma kitabı yazar (tek sayfa: Sayfa1).
fn write_xlsx(path: &Path, table: &TableData) -> Result<u64, String> {
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    let file = fs::File::create(path).map_err(|e| crate::i18n::t(&format!("Hedef dosya oluşturulamadı: {}", e), &format!("Could not create the target file: {}", e)))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#;
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    let workbook = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sayfa1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let workbook_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;

    let mut all_rows: Vec<&Vec<String>> = Vec::with_capacity(table.rows.len() + 1);
    all_rows.push(&table.headers);
    all_rows.extend(table.rows.iter());

    let mut rows_xml = String::new();
    for (r, row) in all_rows.iter().enumerate() {
        rows_xml.push_str(&format!("<row r=\"{}\">", r + 1));
        for (c, cell) in row.iter().enumerate() {
            if cell.is_empty() {
                continue;
            }
            let addr = format!("{}{}", column_letter(c), r + 1);
            match numeric_cell(cell) {
                Some(num) => rows_xml.push_str(&format!("<c r=\"{}\"><v>{}</v></c>", addr, num)),
                None => rows_xml.push_str(&format!(
                    "<c r=\"{}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                    addr,
                    xml_escape(cell)
                )),
            }
        }
        rows_xml.push_str("</row>");
    }
    let sheet = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>{}</sheetData></worksheet>",
        rows_xml
    );

    for (name, body) in [
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", root_rels),
        ("xl/workbook.xml", workbook),
        ("xl/_rels/workbook.xml.rels", workbook_rels),
        ("xl/worksheets/sheet1.xml", sheet.as_str()),
    ] {
        zip.start_file(name, opts).map_err(|e| crate::i18n::t(&format!("Excel paketi yazılamadı: {}", e), &format!("Excel package could not be written: {}", e)))?;
        zip.write_all(body.as_bytes())
            .map_err(|e| crate::i18n::t(&format!("Excel paketi yazılamadı: {}", e), &format!("Excel package could not be written: {}", e)))?;
    }
    zip.finish().map_err(|e| crate::i18n::t(&format!("Excel dosyası tamamlanamadı: {}", e), &format!("Excel file could not be completed: {}", e)))?;

    fs::metadata(path).map(|m| m.len()).map_err(|e| crate::i18n::t(&format!("Çıktı okunamadı: {}", e), &format!("Output could not be read: {}", e)))
}

// ---------------------------------------------------------------------------
// Ana dönüşüm
// ---------------------------------------------------------------------------

pub fn convert(input: &Path, output: &Path, target: &str) -> Result<ConvertOutcome, String> {
    if !input.exists() {
        return Err(crate::i18n::t("Kaynak dosya bulunamadı.", "Source file not found.").to_string());
    }
    if input == output {
        return Err(crate::i18n::t("Kaynak ve hedef aynı dosya olamaz.", "Source and target cannot be the same file.").to_string());
    }
    let source_format = extension_of(&input.to_string_lossy());
    let target = target.trim().trim_start_matches('.').to_lowercase();
    if target.is_empty() {
        return Err(crate::i18n::t("Hedef biçim seçilmedi.", "No target format selected.").to_string());
    }
    let allowed = targets_for(&source_format);
    if !allowed.contains(&target) {
        return Err(crate::i18n::t(&format!(
            "{} → {} dönüşümü desteklenmiyor.",
            source_format.to_uppercase(),
            target.to_uppercase()
        ), &format!(
            "Conversion {} → {} is not supported.",
            source_format.to_uppercase(),
            target.to_uppercase()
        )));
    }
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|e| crate::i18n::t(&format!("Hedef klasör oluşturulamadı: {}", e), &format!("Could not create the target folder: {}", e)))?;
    }

    let stem = input
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "donusturulen".to_string());

    let mut note = String::new();
    let written = match target.as_str() {
        "pdf" => {
            if is_image(&source_format) {
                write_image_pdf(output, input, &stem)?
            } else {
                let text = read_source_text(input)?;
                if text.trim().is_empty() {
                    return Err(
                        crate::i18n::t("Kaynakta metin bulunamadı. Taranmış (görüntü tabanlı) PDF'ler metin içermez.", "No text found in the source. Scanned (image-based) PDFs contain no text.")
                            .to_string(),
                    );
                }
                note = crate::i18n::t("PDF çıktısı Helvetica/WinAnsi kullanır; ı, İ, ş, Ş, ğ, Ğ karakterleri sadeleştirilir.", "PDF output uses Helvetica/WinAnsi; the characters ı, İ, ş, Ş, ğ, Ğ are simplified.")
                    .to_string();
                write_pdf_file(output, &text, &stem)?
            }
        }
        "docx" => {
            let text = read_source_text(input)?;
            if text.trim().is_empty() {
                return Err(crate::i18n::t("Kaynakta metin bulunamadı; DOCX oluşturulamadı.", "No text found in the source; DOCX could not be created.").to_string());
            }
            write_docx_file(output, &text, "")?
        }
        "html" => {
            let text = read_source_text(input)?;
            write_html_file(output, &text, &stem, matches!(source_format.as_str(), "md" | "markdown"))?
        }
        "md" => {
            let text = if matches!(source_format.as_str(), "csv" | "json" | "xlsx") {
                read_table_any(input, &source_format)?.to_markdown()
            } else {
                read_source_text(input)?
            };
            if text.trim().is_empty() {
                return Err(crate::i18n::t("Kaynakta metin bulunamadı.", "No text found in the source.").to_string());
            }
            fs::write(output, text.as_bytes()).map_err(|e| crate::i18n::t(&format!("Yazılamadı: {}", e), &format!("Could not write: {}", e)))?;
            fs::metadata(output).map(|m| m.len()).unwrap_or(0)
        }
        "txt" => {
            let text = read_source_text(input)?;
            if text.trim().is_empty() {
                return Err(crate::i18n::t("Kaynakta metin bulunamadı.", "No text found in the source.").to_string());
            }
            fs::write(output, text.as_bytes()).map_err(|e| crate::i18n::t(&format!("Yazılamadı: {}", e), &format!("Could not write: {}", e)))?;
            fs::metadata(output).map(|m| m.len()).unwrap_or(0)
        }
        "xlsx" => {
            let table = read_table_any(input, &source_format)?;
            if table.rows.is_empty() && table.headers.iter().all(|h| h.trim().is_empty()) {
                return Err(crate::i18n::t("Kaynakta tablo verisi bulunamadı.", "No table data found in the source.").to_string());
            }
            note = crate::i18n::t("Excel çıktısı tek çalışma sayfası (Sayfa1) olarak yazıldı.", "Excel output was written as a single worksheet (Sheet1).").to_string();
            write_xlsx(output, &table)?
        }
        "json" => {
            let bytes = match source_format.as_str() {
                "csv" => csv_to_json_bytes(input)?,
                "xlsx" => read_xlsx_table(input)?.to_json()?,
                _ => {
                    let text = read_source_text(input)?;
                    serde_json::from_str::<serde_json::Value>(&text)
                        .map_err(|e| crate::i18n::t(&format!("Geçersiz JSON: {}", e), &format!("Invalid JSON: {}", e)))?;
                    text.into_bytes()
                }
            };
            fs::write(output, &bytes).map_err(|e| crate::i18n::t(&format!("Yazılamadı: {}", e), &format!("Could not write: {}", e)))?;
            bytes.len() as u64
        }
        "csv" => {
            let bytes = if source_format == "xlsx" {
                read_xlsx_table(input)?.to_csv()?
            } else {
                json_to_csv_bytes(input)?
            };
            fs::write(output, &bytes).map_err(|e| crate::i18n::t(&format!("Yazılamadı: {}", e), &format!("Could not write: {}", e)))?;
            bytes.len() as u64
        }
        t if is_image(t) => convert_image_file(output, input, t)?,
        other => return Err(crate::i18n::t(&format!("Bilinmeyen hedef biçim: {}", other), &format!("Unknown target format: {}", other))),
    };

    if note.is_empty() && source_format == "pdf" {
        note = crate::i18n::t("PDF'ten metin çıkarıldı; taranmış görüntü PDF'lerinde metin bulunmaz.", "Text was extracted from the PDF; scanned image PDFs contain no text.").to_string();
    }

    Ok(ConvertOutcome {
        output_path: output.to_string_lossy().to_string(),
        written_bytes: written,
        source_format,
        target_format: target,
        note,
    })
}

/// Hedefin varsayılan adını üretir (`rapor.pdf` → `rapor.docx`).
pub fn suggested_output(input: &str, target: &str) -> String {
    let p = PathBuf::from(input);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "donusturulen".to_string());
    let name = format!("{}.{}", stem, target);
    match p.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir.join(name).to_string_lossy().to_string(),
        _ => name,
    }
}

// ---------------------------------------------------------------------------
// Tauri komutları
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn pick_convert_input() -> Result<Option<String>, String> {
    let file = rfd::FileDialog::new()
        .set_title(crate::i18n::t("Dönüştürülecek dosyayı seç", "Select the file to convert"))
        .pick_file();
    Ok(file.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn pick_convert_output(suggested: String, target: String) -> Result<Option<String>, String> {
    let mut dialog = rfd::FileDialog::new()
        .set_title(crate::i18n::t("Dönüştürülen dosyayı kaydet", "Save the converted file"))
        .set_file_name(&suggested);
    if !target.trim().is_empty() {
        dialog = dialog.add_filter(&target.to_uppercase(), &[target.trim()]);
    }
    Ok(dialog.save_file().map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn convert_file(input_path: String, output_path: String, target: String) -> Result<ConvertOutcome, String> {
    let input = PathBuf::from(&input_path);
    let output = if output_path.trim().is_empty() {
        PathBuf::from(suggested_output(&input_path, &target))
    } else {
        PathBuf::from(&output_path)
    };
    convert(&input, &output, &target)
}

#[tauri::command]
pub fn convert_targets(input_path: String) -> Vec<String> {
    targets_for(&extension_of(&input_path))
}

#[tauri::command]
pub fn suggest_convert_output(input_path: String, target: String) -> String {
    suggested_output(&input_path, &target)
}

/// Kullanıcının İndirilenler klasörü — radial picker çıktısı buraya yazılır.
fn downloads_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .map(|u| u.join("Downloads"))
        .filter(|p| p.is_dir())
}

/// Benzersiz çıktı adı üretir: "ad (converted).ext", varsa "ad (converted 2).ext"…
fn unique_output_path(dir: &Path, input: &Path, target: &str) -> PathBuf {
    let stem = input
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "dosya".to_string());
    for n in 0..99 {
        let candidate = if n == 0 {
            format!("{stem} (converted).{target}")
        } else {
            format!("{stem} (converted {n}).{target}")
        };
        let path = dir.join(candidate);
        if !path.exists() {
            return path;
        }
    }
    dir.join(format!("{stem} (converted {}).{target}", std::process::id()))
}

/// Radial picker dönüşümü: çıktıyı doğrudan İndirilenler klasörüne yazar.
#[tauri::command]
pub fn convert_to_downloads(input_path: String, target: String) -> Result<ConvertOutcome, String> {
    let input = PathBuf::from(&input_path);
    let downloads = downloads_dir().ok_or_else(|| {
        crate::i18n::t("İndirilenler klasörü bulunamadı.", "The Downloads folder could not be found.")
    })?;
    fs::create_dir_all(&downloads).map_err(|e| {
        crate::i18n::t(&format!("İndirilenler klasörü oluşturulamadı: {}", e), &format!("Could not create the Downloads folder: {}", e))
    })?;
    let output = unique_output_path(&downloads, &input, &target);
    convert(&input, &output, &target)
}

/// Raporları PDF olarak dışa aktarır (dönüştürücüdeki PDF üreticisini kullanır).
#[tauri::command]
pub fn export_report_pdf(
    report_type: String,
    save_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    fn lock<'a, T>(m: &'a std::sync::Mutex<T>) -> std::sync::MutexGuard<'a, T> {
        m.lock().unwrap_or_else(|e| e.into_inner())
    }

    let (title, body) = match report_type.as_str() {
        "scan" => {
            let guard = lock(&state.last_scan_result);
            let scan = guard
                .as_ref()
                .ok_or_else(|| crate::i18n::t("Henüz bir disk taraması yapılmadı.", "No disk scan has been run yet.").to_string())?;
            let mut text = crate::i18n::t(
                &format!(
                    "Kök: {}\nToplam: {} dosya · {} bayt\n\nEN BÜYÜK DOSYALAR\n",
                    scan.root_path, scan.total_files, scan.total_bytes
                ),
                &format!(
                    "Root: {}\nTotal: {} files · {} bytes\n\nLARGEST FILES\n",
                    scan.root_path, scan.total_files, scan.total_bytes
                ),
            );
            for f in scan.top_files.iter().take(60) {
                text.push_str(&crate::i18n::t(&format!("{}  —  {} bayt\n{}\n\n", f.name, f.size, f.path), &format!("{}  —  {} bytes\n{}\n\n", f.name, f.size, f.path)));
            }
            text.push_str(crate::i18n::l("\nEN BÜYÜK KLASÖRLER\n", "\nLARGEST FOLDERS\n"));
            for d in scan.top_folders.iter().take(40) {
                text.push_str(&crate::i18n::t(&format!("{}  —  {} bayt\n{}\n\n", d.name, d.size, d.path), &format!("{}  —  {} bytes\n{}\n\n", d.name, d.size, d.path)));
            }
            (crate::i18n::t("Disk ve Klasör Analizi", "Disk and Folder Analysis"), text)
        }
        "duplicates" => {
            let guard = lock(&state.last_duplicate_result);
            let dup = guard
                .as_ref()
                .ok_or_else(|| crate::i18n::t("Henüz bir yinelenen dosya taraması yapılmadı.", "No duplicate-file search has been run yet.").to_string())?;
            let mut text = crate::i18n::t(
                &format!(
                    "Kök: {}\nGrup: {} · Kopya: {} · Boşa harcanan: {} bayt\n\n",
                    dup.root_path, dup.total_duplicate_groups, dup.total_duplicate_files, dup.total_wasted_bytes
                ),
                &format!(
                    "Root: {}\nGroups: {} · Duplicates: {} · Wasted: {} bytes\n\n",
                    dup.root_path, dup.total_duplicate_groups, dup.total_duplicate_files, dup.total_wasted_bytes
                ),
            );
            for (i, g) in dup.groups.iter().enumerate() {
                text.push_str(&crate::i18n::t(&format!("Grup {} — {} bayt (hash {})\n", i + 1, g.size, g.hash), &format!("Group {} — {} bytes (hash {})\n", i + 1, g.size, g.hash)));
                for f in &g.files {
                    text.push_str(&format!("  {}\n", f.path));
                }
                text.push('\n');
            }
            (crate::i18n::t("Yinelenen Dosyalar Analizi", "Duplicate File Analysis"), text)
        }
        "cleanup" => {
            let guard = lock(&state.last_cleanup_summary);
            let clean = guard
                .as_ref()
                .ok_or_else(|| crate::i18n::t("Henüz bir temizlik analizi yapılmadı.", "No cleanup analysis has been run yet.").to_string())?;
            let mut text = crate::i18n::t(
                &format!(
                    "Kazanılabilir: {} bayt · Düşük risk: {} bayt\n\n",
                    clean.estimated_reclaimable_bytes, clean.low_risk_bytes
                ),
                &format!(
                    "Reclaimable: {} bytes · Low risk: {} bytes\n\n",
                    clean.estimated_reclaimable_bytes, clean.low_risk_bytes
                ),
            );
            for c in &clean.candidates {
                text.push_str(&crate::i18n::t(&format!(
                    "{} — {} bayt ({:?})\n{}\n{}\n\n",
                    c.name, c.size, c.risk_level, c.description, c.path
                ), &format!(
                    "{} — {} bytes ({:?})\n{}\n{}\n\n",
                    c.name, c.size, c.risk_level, c.description, c.path
                )));
            }
            (crate::i18n::t("Güvenli Temizlik Önerileri", "Safe Cleanup Suggestions"), text)
        }
        "quarantine" => {
            let records = state.quarantine.get_records()?;
            let mut text = crate::i18n::t(&format!("Toplam kayıt: {}\n\n", records.len()), &format!("Total records: {}\n\n", records.len()));
            for r in &records {
                text.push_str(&crate::i18n::t(&format!(
                    "#{} · {} bayt · {:?}\n{}\n\n",
                    r.id, r.size, r.status, r.original_path
                ), &format!(
                    "#{} · {} bytes · {:?}\n{}\n\n",
                    r.id, r.size, r.status, r.original_path
                )));
            }
            (crate::i18n::t("Karantina Geçmişi", "Quarantine History"), text)
        }
        _ => return Err(crate::i18n::t("Geçersiz rapor türü", "Invalid report type").to_string()),
    };

    let header = crate::i18n::t(
        &format!(
            "{}\nDiskavo 1.0 · {}\n\nDİKKAT: Bu rapor dosya yolları ve meta veriler içerir.\n\n",
            title,
            chrono::Local::now().format("%Y-%m-%d %H:%M")
        ),
        &format!(
            "{}\nDiskavo 1.0 · {}\n\nWARNING: This report contains file paths and metadata.\n\n",
            title,
            chrono::Local::now().format("%Y-%m-%d %H:%M")
        ),
    );
    write_pdf_file(Path::new(&save_path), &format!("{}{}", header, body), &title)?;
    Ok(crate::i18n::t(&format!("PDF raporu kaydedildi: {}", save_path), &format!("PDF report saved: {}", save_path)))
}
