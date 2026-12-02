# Uçtan uca testler

Release uygulamasını izole bir sandbox ortamında çalıştırır ve WebView2 DevTools (CDP) üzerinden
gerçek Tauri komutlarını ve arayüz tıklamalarını doğrular. Gerçek kullanıcı verisine dokunulmaz:
`LOCALAPPDATA`, `APPDATA`, `TEMP` ve WebView2 profili `scripts/e2e/sandbox/` altına yönlendirilir.

```powershell
npx tauri build --no-bundle
node scripts/e2e/functional.mjs   # 61 kontrol: tarama, iptal, yinelenen, karantina, temizlik, rapor, başlangıç
node scripts/e2e/ui.mjs           # 33 kontrol: sayfa akışları + açık/koyu ekran görüntüleri (scripts/e2e/shots/)
```

Farklı bir exe için `DC_EXE` ortam değişkenini verin.

Notlar:
- `USERPROFILE` yönlendirilmez (değişirse WebView2 açılmaz). Bu yüzden gerçek İndirilenler klasörü
  yalnızca okunur; `old_downloads` adayı testte asla temizlenmez.
- Başlangıç testi HKCU\…\Run altına zararsız bir `DeepCleanE2E` değeri ekler ve test sonunda
  (başarısız olsa da) siler; çıktıdaki `REGISTRY_CLEAN true` bunu doğrular.
- `functional.mjs` önce çalıştırılmalıdır; `ui.mjs` onun oluşturduğu sandbox'ı kullanır.

## Temiz kurulum + medya (`fresh.mjs`)

Boş AppData ile ilk açılışı simüle eder: tüm sayfaları gezer, HUD'u açar (komutun donmadığını doğrular), Alt+Q overlay'ini açar ve gerçek medya oturumunu sınar. Medya bölümü için bir şarkı çalıyor olmalı; test duraklat/oynat yapar, sesi geçici değiştirip geri alır.

```powershell
node scripts/e2e/fresh.mjs
```

## Sayfa sayfa düğme testi (`pages.mjs`)

Yinelenenler, Boş Klasörler, Büyük Dosyalar ve Karantina sayfalarında her düğme, filtre, arama kutusu ve onay penceresini sandbox verisi üzerinde dener (87 kontrol, Boş Klasörler silme akışı dahil). "Göster"/"Gezginde aç" düğmeleri gerçekten Explorer açar (test sonunda kapatılır); "Dosyayı aç" Not Defteri'ni açıp kapatır. Native klasör seçici (Gözat) otomatik denenmez.

```powershell
node scripts/e2e/pages.mjs
```

## Akıllı Düzenleyici (`organizer.mjs`)

Plan → seçim → onay → uygula → geri al → "Bu klasör ne için?" akışını sandbox'ta gerçek arayüzle dener (41 kontrol): sınıflandırma (ad, uzantı, içerik ipucu), yıla göre klasörleme, atlanan dosyalar (yarım indirme, kısayol, yeni dosya, alt klasörler), iptal, taşıma, geri alma ve boş klasör temizliği.

## Komut Paleti birim testleri (`palette-unit.mjs`)

Arayüz açmaz; hesap makinesi, bulanık eşleştirme ve palet motoru mantığını (144 kontrol) doğrudan çalıştırır. Oyun/çalışma sırasında güvenle koşulabilir.

## Komut Paleti arayüz testi (`overlay-palette.mjs`)

Gerçek Alt+Q panelini açar: **ekranda görünür, odak alır ve her zaman üstte kalır.** Tam ekran oyun ya da yazı yazarken çalıştırma.

## Sistem Merkezi + Oyun Modu + Mikser (`sysmix.mjs`)

19 kontrol: süreç grupları, korumalı süreçlerin reddedilmesi, Oyun Modu turu (kendi başlattığı yük sürecinin önceliği düşer ve geri gelir, kayıt dosyası yazılır/silinir), mikserde 1 birimlik ses değişimi ve geri alınması, panelde Sistem/Mikser sekmeleri. Overlay'i kısa süre açar (odak alır); oyun sırasında çalıştırma.

## Gerçek simgeler (`icons.mjs`)
Alt+Q paletinde "hesap", "steam", "chrome", "belgeler" aratıp uygulama, dosya ve klasör satırlarındaki gerçek Windows simgelerini ekran görüntüsü olarak kaydeder (`shots/icons-*.png`). Overlay'i kısa süre açar (odak alır); oyun sırasında çalıştırma.

## Hız testi (`speedtest.mjs`)
Hız Testi sayfasında "BAŞLA"ya basar; ping, indirme ve yükleme evrelerinde canlı kadran/grafik ekran görüntülerini alır (`shots/speed-*.png`). **Gerçek internet trafiği üretir** (yaklaşık 60 MB indirme + 20 MB yükleme, ~35 sn).

## Dedektif anlama testi (`detective-unit.mjs`)
Depolama Dedektifi'nin yazım hatalı, bitişik/eksik harfli, İngilizce ve birleşik sorularını yerel olarak sınar (126 kontrol). Uygulama açmaz.

```powershell
node scripts/e2e/detective-unit.mjs
```

## Hızlı çevirici halkası (`radial.mjs`)
`--radial <dosya>` ile halkayı açar, bir dilimin üzerine gelip ekran görüntüsü alır (`shots/radial-*.png`).
