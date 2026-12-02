# Diskavo

**Diskavo**, Windows 10 ve Windows 11 için Rust + Tauri 2 ile geliştirilmiş, **%100 yerel**, **çevrimdışı** ve **güvenlik odaklı** bir disk analizi, temizlik, dosya düzenleme ve hızlı sistem kontrol uygulamasıdır.

> **Temel tasarım ilkesi:** *"Önce analiz et, etkilenecek dosyaları göster, riskini açıkla, kullanıcı onaylasın, sonra işlem yap."*
> Diskavo asla tek tıkla her şeyi körü körüne silen veya sisteme zarar veren "sahte optimizasyon" araçlarından değildir.

---

## İndirme ve Kurulum

### Hazır Kurulum (Önerilen)
En güncel Windows (x64) kurulum dosyasını (`Diskavo_1.0.0_x64-setup.exe`) **[Releases](https://github.com/Cagan2112/diskavo/releases/latest)** sayfasından indirip çalıştırabilirsiniz.

### Kaynak Koddan Derleme
Gereksinimler: **Node.js 18+**, **Rust & Cargo 1.80+**, **Visual Studio Build Tools (C++ Masaüstü Geliştirme)**.

```powershell
# 1. Bağımlılıkları kurun
npm install

# 2. Geliştirici modunda çalıştırın
npx tauri dev

# 3. Release ve kurulum paketi (NSIS / MSI) oluşturun
npx tauri build
```

Detaylı Windows 10 kurulum adımları için [INSTALL_WINDOWS10.md](./INSTALL_WINDOWS10.md) dosyasına bakabilirsiniz.

---

## Tüm Özellikler

### 1. Disk Analizi ve Depolama İçgörüleri
- **Kullanıcı Kontrollü Tarama & Yönetici Tarama:** Tüm diski zorla taramak yerine seçtiğiniz sürücü veya klasörü çoklu iş parçacığıyla tarar; erişim kısıtlı sistem klasörleri için isteğe bağlı Yönetici (Admin) tarama desteği sunar.
- **Hiyerarşik Alan Dağılımı & Büyük Dosyalar:** Toplam/kullanılan/boş alan grafikleri, en büyük klasörler ve büyük dosyalar anında listelenir; uzantı, kategori (Video, Ses, Arşiv, Belge, Görsel, Kod vb.), boyut ve değiştirilme tarihine göre filtrelenebilir.
- **Yüksek Hata Toleransı & Döngü Koruması:** `Access Denied`, kilitli dosyalar ve uzun yollarda çökmez; symlink/junction döngülerini ve volume atlamalarını engeller.
- **Yinelenen Dosya Bulucu (3 Aşamalı Deduplication):**
  1. Boyut gruplaması ile hızlı eleme,
  2. İlk 4 KB SHA-256 ön-özet kontrolü,
  3. Yalnızca eşleşen adaylar için 64 KB akışlı (streaming) tam SHA-256 — dev dosyalar RAM'e yüklenmez.
  - Dosya adından bağımsız içerik eşitliği bulur; asla otomatik silmez ("En Yeniyi Koru", "En Eskiyi Koru" veya manuel seçim).
- **Boş Klasörler:** Gereksiz boş klasör ağaçlarını tespit edip kontrollü biçimde temizlemenizi sağlar.
- **Büyüme Analizi & Zaman Makinesi:** Önceki taramalarla karşılaştırma yaparak zaman içinde hangi klasörlerin büyüdüğünü ve depolama değişimini takip eder.

### 2. Güvenli Temizlik, Bakım ve Düzenleme
- **Risk Seviyeli Şeffaf Temizlik:**
  - **Düşük Risk (Güvenli):** 24 saatten eski geçici dosyalar (`%TEMP%`), çökme dökümleri (`.dmp`), DirectX gölgelendirici önbellekleri.
  - **Orta Risk (Önbellek):** Chrome, Edge, Brave ve NPM önbellekleri — açık etki açıklamasıyla birlikte, varsayılan olarak seçili değildir.
  - **Yüksek Risk (Ayrı Onay):** İndirilenler (`Downloads`) klasöründeki eski dosyalar; ayrı onay kutusu işaretlenmeden işlem başlamaz.
  - **Motor Düzeyinde Koruma:** `C:\Windows` (`System32`, `WinSxS`, `Installer`), `Program Files`, `ProgramData`, `$Recycle.Bin`, kayıt defteri kovanları, kimlik bilgisi depoları ve başka kullanıcı profilleri kanonik yol doğrulamasıyla (8.3 kısa yol hilelerine karşı korumalı) kesin olarak engellenir.
- **Sağlık Kontrolü & Depolama Asistanı (Depolama Dedektifi):** Tamamen yerel çalışan akıllı asistan; yazım hatalarını (eksik/fazla/yer değiştirmiş harf, yan tuş karışması, bitişik yazım) anlayarak depolama sorularınızı yanıtlar ve temizlik önerileri sunar.
- **Akıllı Dosya Düzenleyici:** İnternet veya yapay zeka modeli gerektirmeden seçilen klasördeki dosyaları türlerine göre (Faturalar, Sözleşmeler, Görseller, Belgeler vb.) sınıflandırır. Alt klasörlere dokunmaz, önce önizleme planı gösterir, `fs::rename` ile güvenli taşır ve tüm işlemleri `organizer_history.json` üzerinden **tek tıkla geri alınabilir** kılar.
- **Başlangıç Programları Yöneticisi:** Registry `Run`/`RunOnce` (HKCU, HKLM, WOW6432Node) ve Başlangıç klasörlerini tarar; devre dışı bırakılan kayıtları yedekler ve tek tıkla geri yükler. Windows güvenlik bileşenleri ve Diskavo'nun kendisi koruma altındadır.
- **Uygulama Kaldırma ve Kalıntı Temizleyici:** Kurulu uygulamaları listeler ve kaldırma sonrasında kalan klasör/kayıt kalıntılarını tespit eder.

### 3. Karantina, Geri Alma ve Raporlama
- **Doğrudan Silme Yerine Karantina:** Seçilen dosyalar `%LOCALAPPDATA%\DiskavoData\Quarantine\` altına benzersiz adlarla taşınır. Sürücüler arası taşımalar SHA-256 ile doğrulanır; işlem anında dosya değiştiyse yarış durumu (race condition) koruması işlemi durdurur.
- **Çakışma Korumalı Geri Yükleme & Çift Onaylı Kalıcı Silme:** Geri yüklerken mevcut dosyaların üzerine yazmaz; kalıcı silme yalnızca ikinci açık onay ile uygulanır.
- **Raporlama ve Geçmiş:** Tüm taramalar yerel SQLite veritabanında tutulur; UTF-8 BOM destekli Excel uyumlu **CSV** ve yapılandırılmış **JSON** olarak dışa aktarılabilir.

### 4. Üretkenlik ve Sistem Araçları
- **Çevrimdışı Dosya Dönüştürücü:** Harici program veya bulut olmadan tamamen yerelde dosya dönüştürür:
  - `PDF` → `TXT`, `DOCX`, `MD`, `HTML`
  - `DOCX` → `TXT`, `MD`, `HTML`, `PDF`
  - `TXT`, `MD`, `HTML`, `CSV`, `JSON` ↔ `TXT`, `MD`, `HTML`, `DOCX`, `PDF`
  - `CSV` ↔ `JSON` ↔ `XLSX` (Excel) ve Markdown tablosu
  - `PNG`, `JPG`, `WEBP`, `BMP`, `GIF` ↔ birbirleri ve `PDF`
- **Radyal Hızlı Dönüştürücü:** Windows Gezgini'nde dönüştürülebilir tek bir dosyaya sağ tıkı ~2 saniye basılı tuttuğunuzda imleçte yuvarlak seçici açılır ve seçilen biçime anında dönüştürür (oyunlarda veya diğer uygulamalarda devreye girmez).
- **İnternet Hız Testi:** Cloudflare uç noktalarıyla canlı kadran üzerinden Ping, Jitter, İndirme ve Yükleme ölçümü; oyun / 4K akış / görüntülü görüşme uygunluk değerlendirmesi ve geçmiş kaydı. *(Uygulamada internete çıkan tek modüldür ve yalnızca siz başlattığınızda çalışır.)*

### 5. Şifre Kasası ve Pano Geçmişi
- **Şifreli Yerel Şifre Kasası:** **Argon2id** + **AES-256-GCM** ile şifrelenen `vault.dat` dosyasında parolalarınızı güvenle saklar. İsteğe bağlı ana parola veya **Windows Credential Manager** anahtar koruması sunar; çözülmüş veriler yalnızca kasa açıkken bellekte tutulur.
- **Pano Geçmişi:** Kopyaladığınız metin ve dosya listelerini belirlediğiniz saklama süresi boyunca yerel olarak kaydeder ve hızlıca tekrar erişmenizi sağlar.

### 6. Alt+Q Hızlı Kontrol Paneli, Sistem Merkezi, Mikser ve HUD
- **Komut Paleti (`Alt+Q`):** Bulanık (fuzzy) Türkçe/İngilizce arama, `> = ? # @` kipleri, anlık hesap makinesi / birim / tarih dönüştürücü, uygulama-dosya-pencere-pano araması ve gerçek Windows simgeleri.
- **Sistem Merkezi & Oyun Modu:** "Bilgisayarı yavaşlatan ne?" teşhisi, uygulama bazlı CPU/RAM izleme, nazikçe kapat / öncelik düşür / sonlandır (sistem süreçleri korunur). **Oyun Modu**, arka plandaki ağır süreçlerin önceliğini düşürür, öndeki uygulamaya ve ses çıkaran süreçlere dokunmaz, eski öncelikleri diske yazar.
- **Uygulama Bazlı Ses Mikseri (WASAPI):** Her uygulama için ayrı ses seviyesi, sessize alma ve canlı ses göstergesi.
- **Tam Ekran Oyun Uyumlu HUD:** CPU, RAM, Disk, GPU ve (opsiyonel Intel PresentMon ile) FPS bilgisini gösteren, şeffaflığı ve konumu ayarlanabilir en üstte kalan gösterge.
- **Windows Gezgini Sağ Tık Entegrasyonu:** Ayarlardan açıldığında klasörlere *"Diskavo ile Analiz Et"*, dosyalara *"Diskavo ile Karantinaya Al"* ve *"Diskavo ile Dönüştür"* menülerini ekler.
- **Tema & Dil:** Türkçe ve İngilizce tam dil desteği; Açık, Koyu ve Sistem temaları.

---

## Teknoloji Yığını

| Katman | Teknoloji | Açıklama |
|---|---|---|
| **Masaüstü Çerçevesi** | Tauri 2 + WebView2 | Düşük RAM kullanımı, küçük kurulum boyutu, yerel Windows API entegrasyonu |
| **Çekirdek Motor** | Rust | Bellek güvenliği, çoklu iş parçacıklı tarama, streaming SHA-256, Argon2id + AES-256-GCM |
| **Arayüz** | React 18 + TypeScript + Vite | Modern, tip güvenli ve hızlı reaktif arayüz |
| **Stil & Tipografi** | Tailwind CSS + Lucide Icons + IBM Plex Sans / JetBrains Mono | Semantik token tabanlı açık/koyu tema |
| **Veritabanı** | SQLite 3 (`rusqlite` bundled) | %100 yerel tarama, karantina ve denetim geçmişi |

---

## Gizlilik ve Güvenlik Güvencesi

1. **Çevrimdışı Mimari:** Dosya adlarınız, yollarınız veya içerikleriniz asla dış sunuculara gönderilmez. Tek ağ kullanımı, siz başlattığınızda çalışan Hız Testi modülüdür.
2. **Sıfır Telemetri:** Analitik, izleme, reklam veya zorunlu hesap/giriş sistemi içermez.
3. **Sahte Optimizasyon Yok:** Registry cleaner, RAM booster veya rastgele sistem servisi kapatma gibi zararlı özellikler bulunmaz.
4. **Detaylı Güvenlik Modeli:** Koruma katmanları ve güvenlik politikası için [SECURITY.md](./SECURITY.md) dosyasını inceleyebilirsiniz.

---

## Lisans

Bu proje [MIT Lisansı](./LICENSE) ile lisanslanmıştır.
