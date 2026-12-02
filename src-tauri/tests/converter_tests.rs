//! Dönüştürücünün uçtan uca doğrulanması: gerçek dosyalarla gidiş-dönüş.

use std::fs;

use diskavo_lib::converter::{convert, pdf_to_text};

#[test]
fn text_docx_roundtrip_preserves_lines() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("a.txt");
    fs::write(&src, "Merhaba dunya\nikinci satir").unwrap();

    let docx = dir.path().join("a.docx");
    let out = convert(&src, &docx, "docx").unwrap();
    assert_eq!(out.target_format, "docx");
    assert!(docx.exists() && fs::metadata(&docx).unwrap().len() > 0);

    let back = dir.path().join("a2.txt");
    convert(&docx, &back, "txt").unwrap();
    let text = fs::read_to_string(&back).unwrap();
    assert!(text.contains("Merhaba dunya"), "metin: {:?}", text);
    assert!(text.contains("ikinci satir"), "metin: {:?}", text);
}

#[test]
fn markdown_to_html_and_back_to_text() {
    let dir = tempfile::tempdir().unwrap();
    let md = dir.path().join("n.md");
    fs::write(&md, "# Baslik\n\n- bir\n- iki\n").unwrap();

    let html = dir.path().join("n.html");
    convert(&md, &html, "html").unwrap();
    let h = fs::read_to_string(&html).unwrap();
    assert!(h.contains("<h1>Baslik</h1>"), "html: {:?}", h);
    assert!(h.contains("<li>bir</li>"), "html: {:?}", h);

    let txt = dir.path().join("n.txt");
    convert(&html, &txt, "txt").unwrap();
    let t = fs::read_to_string(&txt).unwrap();
    assert!(t.contains("Baslik"), "metin: {:?}", t);
    assert!(!t.contains("<h1>"), "html etiketleri temizlenmeli: {:?}", t);
}

#[test]
fn csv_json_roundtrip_keeps_rows() {
    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("v.csv");
    fs::write(&csv_path, "ad,yas\nAli,30\nVeli,40\n").unwrap();

    let json_path = dir.path().join("v.json");
    convert(&csv_path, &json_path, "json").unwrap();
    let json = fs::read_to_string(&json_path).unwrap();
    assert!(json.contains("Ali") && json.contains("Veli"), "json: {:?}", json);

    let back = dir.path().join("v2.csv");
    convert(&json_path, &back, "csv").unwrap();
    let csv = fs::read_to_string(&back).unwrap();
    assert!(csv.contains("ad,yas"), "csv: {:?}", csv);
    assert!(csv.contains("Ali,30"), "csv: {:?}", csv);
}

#[test]
fn csv_xlsx_csv_roundtrip_keeps_values() {
    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("tablo.csv");
    fs::write(&csv_path, "ad,yas,sehir\nAli,30,Ankara\nVeli,40,Izmir\n").unwrap();

    let xlsx = dir.path().join("tablo.xlsx");
    let out = convert(&csv_path, &xlsx, "xlsx").unwrap();
    assert_eq!(out.target_format, "xlsx");
    assert!(xlsx.exists() && fs::metadata(&xlsx).unwrap().len() > 0);

    let back = dir.path().join("tablo2.csv");
    convert(&xlsx, &back, "csv").unwrap();
    let text = fs::read_to_string(&back).unwrap();
    assert!(text.contains("ad,yas,sehir"), "csv: {:?}", text);
    assert!(text.contains("Ali,30,Ankara"), "csv: {:?}", text);
    assert!(text.contains("Veli,40,Izmir"), "csv: {:?}", text);
}

#[test]
fn xlsx_feeds_json_markdown_and_pdf() {
    let dir = tempfile::tempdir().unwrap();
    let csv_path = dir.path().join("k.csv");
    fs::write(&csv_path, "ad,yas\nAli,30\nVeli,40\n").unwrap();
    let xlsx = dir.path().join("k.xlsx");
    convert(&csv_path, &xlsx, "xlsx").unwrap();

    let json = dir.path().join("k.json");
    convert(&xlsx, &json, "json").unwrap();
    let j = fs::read_to_string(&json).unwrap();
    assert!(j.contains("\"ad\"") && j.contains("Veli"), "json: {:?}", j);

    let md_from_csv = dir.path().join("k.md");
    convert(&csv_path, &md_from_csv, "md").unwrap();
    let m = fs::read_to_string(&md_from_csv).unwrap();
    assert!(m.starts_with("| ad | yas |"), "markdown tablosu: {:?}", m);
    assert!(m.contains("| --- |"), "markdown ayracı yok: {:?}", m);
    assert!(m.contains("| Ali | 30 |"), "satır yok: {:?}", m);

    let pdf = dir.path().join("k.pdf");
    convert(&xlsx, &pdf, "pdf").unwrap();
    let bytes = fs::read(&pdf).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.4"), "PDF imzası yok");
    assert!(pdf_to_text(&bytes).contains("Ali"), "PDF tablo metni eksik");
}

#[test]
fn text_to_pdf_then_extract_again() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("r.txt");
    fs::write(&src, "PDF testi satiri\nikinci satir burada").unwrap();

    let pdf_path = dir.path().join("r.pdf");
    let out = convert(&src, &pdf_path, "pdf").unwrap();
    assert!(out.written_bytes > 0);

    let bytes = fs::read(&pdf_path).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.4"), "PDF imzasi yok");
    let text = pdf_to_text(&bytes);
    assert!(text.contains("PDF testi satiri"), "cikarilan: {:?}", text);
    assert!(text.contains("ikinci satir burada"), "cikarilan: {:?}", text);
}

#[test]
fn unsupported_target_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("x.txt");
    fs::write(&src, "icerik").unwrap();
    let err = convert(&src, &dir.path().join("x.csv"), "csv");
    assert!(err.is_err(), "txt -> csv desteklenmemeli");
}

/// 2x2 kırmızı PNG üretir.
fn sample_png() -> Vec<u8> {
    let img = image::DynamicImage::new_rgb8(2, 2);
    let mut png = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .unwrap();
    png
}

#[test]
fn image_converts_between_formats() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("kaynak.png");
    fs::write(&src, sample_png()).unwrap();

    for target in ["webp", "jpg", "bmp", "gif"] {
        let out = dir.path().join(format!("cikti.{}", target));
        let result = convert(&src, &out, target).unwrap();
        assert_eq!(result.target_format, target);
        assert!(out.exists() && fs::metadata(&out).unwrap().len() > 0, "{} çıktısı boş", target);
        let decoded = image::ImageReader::open(&out)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap_or_else(|e| panic!("{} çözülemedi: {}", target, e));
        assert_eq!((decoded.width(), decoded.height()), (2, 2));
    }
}

#[test]
fn image_targets_exclude_source_format() {
    assert!(diskavo_lib::converter::targets_for("png").contains(&"webp".to_string()));
    assert!(diskavo_lib::converter::targets_for("png").contains(&"jpg".to_string()));
    assert!(!diskavo_lib::converter::targets_for("png").contains(&"png".to_string()));
    assert!(diskavo_lib::converter::targets_for("jpeg").contains(&"png".to_string()));
    assert!(!diskavo_lib::converter::targets_for("jpeg").contains(&"jpg".to_string()));
}

#[test]
fn unsupported_image_target_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("k.png");
    fs::write(&src, sample_png()).unwrap();
    let err = convert(&src, &dir.path().join("k.tif"), "tif");
    assert!(err.is_err(), "png -> tif desteklenmemeli");
}

#[test]
fn right_click_menu_keys_cover_converter_formats() {
    use diskavo_lib::shell_integration;
    // JPG/JPEG gibi eşdeğer uzantılar tek anahtara indirgenmeli.
    let keys = shell_integration::CONVERT_EXTS.iter().map(|e| shell_integration::convert_menu_key(e)).collect::<Vec<_>>();
    let mut sorted = keys.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(keys.len(), sorted.len(), "anahtarlar tekrar etmemeli");
    assert!(keys.iter().any(|k| k.ends_with(r"SystemFileAssociations\.png\shell\DeepCleanConvert")));
    assert!(keys.iter().any(|k| k.ends_with(r"SystemFileAssociations\.pdf\shell\DeepCleanConvert")));
    assert!(!keys.iter().any(|k| k.ends_with(r"\.exe\shell\DeepCleanConvert")));
}

#[test]
fn cli_args_parsed_for_right_click_actions() {
    use diskavo_lib::{parse_convert_arg, parse_quarantine_arg};
    let args = vec!["deep-clean".to_string(), "--quarantine".to_string(), r"C:\a.txt".to_string()];
    assert_eq!(parse_quarantine_arg(&args).as_deref(), Some(r"C:\a.txt"));
    let args = vec!["deep-clean".to_string(), "--convert".to_string(), r"C:\b.png".to_string()];
    assert_eq!(parse_convert_arg(&args).as_deref(), Some(r"C:\b.png"));
    assert!(parse_quarantine_arg(&["deep-clean".to_string()]).is_none());
    assert!(parse_convert_arg(&["deep-clean".to_string(), "--convert".to_string()]).is_none());
}
