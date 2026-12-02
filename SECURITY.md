# Diskavo — Güvenlik Tasarımı ve Risk Sınıflandırması

Bu belge, **Diskavo** uygulamasının mimari güvenlik prensiplerini, risk sınıflarını, işletim sistemi bütünlüğü korumalarını ve veri gizliliği standartlarını açıklar.

---

## 1. Temel Güvenlik Prensipleri

1. **Varsayılan Mod Salt Okunurdur:** Tarama ve analiz aşamalarında hiçbir dosya değiştirilmez, taşınmaz veya silinmez.
2. **Kullanıcı Onayı Olmadan Asla Eylem Yok:** Tek bir dosyanın dahi karantinaya alınması veya silinmesi için kullanıcının açık onayı şarttır.
3. **Karantina Önceliği:** Doğrudan ve geri döndürülemez kalıcı silme yerine tüm dosyalar öncelikle karantina kasasına taşınır.
4. **Sıfır Telemetri ve Yerel İzolasyon:** Ağ soketleri oluşturulmaz; kullanıcı dosya adları, içerikleri veya sistem bilgisi hiçbir uzak sunucuya aktarılmaz.

---

## 2. Risk Sınıflandırması

| Risk Sınıfı | Tanım | Konum / Hedef Örnekleri | Varsayılan Durum |
|---|---|---|---|
| **Düşük Risk (Low)** | Güvenli olduğu doğrulanmış eski geçici dosyalar | `%TEMP%` (24 saatten eski), Crash Dumps (`.dmp`), DirectX Shader Cache | Seçili |
| **Orta Risk (Medium)** | Uygulama ve web tarayıcı önbellekleri | Chrome/Edge web önbelleği, NPM cache | Seçili Değil (Kullanıcı seçer, açık etki uyarısı verilir) |
| **Yüksek Risk (High)** | Kişisel veri içerebilecek eski kullanıcı dosyaları | `Downloads` (30 günden eski dosyalar) | Seçili Değil (Onay penceresinde ayrı onay kutusu zorunlu) |
| **Kritik / Engellenen (Critical)** | İşletim sistemi ve program çalıştırma bütünlüğü | `C:\Windows`, `System32`, `WinSxS`, `Program Files`, `bootmgr` | **KESİNLİKLE ENGELLİ** (Önerilemez, silinemez) |

---

## 3. Sistem Koruma Mekanizmaları

### 3.1. Kritik Dizin Filtresi (`FilesystemSafety::is_critical_system_path`)
Kod tabanında yer alan güvenlik modülü, aşağıdaki konumları otomatik olarak kilitler:
- **Sürücü kökünün hemen altındaki** sistem klasörleri (her sürücüde): `Windows`, `Program Files`, `Program Files (x86)`, `ProgramData`, `Recovery`, `System Volume Information`, `$Recycle.Bin`, `$Windows.~BT`, `$Windows.~WS`, `$WinREAgent`, `Boot`, `EFI`
- Her derinlikte: `System32`, `SysWOW64`, `WinSxS`
- Sürücü kök yolları (`C:\`, `D:\`, `\\?\C:\`)
- Çekirdek ve önyükleme dosyaları: `pagefile.sys`, `swapfile.sys`, `hiberfil.sys`, `bootmgr`, `bootnxt`
- Kayıt defteri kovanları: `NTUSER.DAT*`, `UsrClass.dat*`
- Kullanıcıya özel hassas depolar: `Microsoft\Protect`, `Crypto`, `Credentials`, `Vault`, `SystemCertificates`
- **Başka kullanıcıların profilleri** (`C:\Users\<başka>`). Yalnızca oturum açan kullanıcının profili ve `C:\Users\Public` işlenebilir; uygulama yönetici olarak çalışsa bile geçerlidir.
- Diskavo'nun kendi veri klasörü (`%LOCALAPPDATA%\DiskavoData`: veritabanı, karantina, yedekler)

Kontrol yol bileşenleri üzerinden yapılır ve hem verilen yola hem de **kanonik** yola uygulanır. Böylece 8.3 kısa adları (`C:\PROGRA~1`), göreli yollar ve `..` hileleri korumayı aşamaz. Kök-bağlı eşleşme sayesinde `D:\Projeler\boot` gibi kullanıcı klasörleri yanlışlıkla engellenmez.

Bu yollara yönelik herhangi bir karantina veya silme isteği çekirdek motor düzeyinde derhal reddedilir (`GÜVENLİK ENGELİ`).

### 3.2. Sembolik Bağ ve Junction Döngüsü Koruması
Windows üzerindeki kavşak noktaları (Junction / Reparse Point) veya dizin sembolik bağları (directory symlinks):
- Tarayıcı tarafından tespit edilir (`FILE_ATTRIBUTE_REPARSE_POINT`).
- Özyinelemeli (recursive) tarayıcı bu bağların içine girmez; böylece sonsuz döngüler ve seçilen alanın dışındaki kritik konumlara sıçramalar engellenir.

### 3.3. Yarış Durumu (Race Condition) ve Doğrulama
Kullanıcı bir dosyayı karantinaya almak veya silmek istediğinde, işlemden milisaniyeler önce `FilesystemSafety::verify_file_for_action` tetiklenir:
1. Dosyanın fiziksel olarak hâlâ var olduğu doğrulanır.
2. Dosya boyutunun tarama anındaki boyutla uyuştuğu doğrulanır.
3. Dosya değiştirilme zamanının tarama anındaki zamanla uyuştuğu doğrulanır.
4. Dosyanın sembolik bağ veya reparse point olmadığı teyit edilir.

Eğer dosya taramadan sonra başka bir program veya kullanıcı tarafından değiştirilmişse işlem güvenlik amacıyla iptal edilir.

Arayüz, karantina isteğiyle birlikte taramada görülen boyutu ve değiştirilme zamanını (`QuarantineRequest`) gönderir. Temizlik önerilerinde dosya listesi, onay anında backend tarafından aynı yaş/derinlik kurallarıyla yeniden toplanır; klasörlerin kendisi asla taşınmaz.

### 3.4. Karantina ve Hedef Çakışma Koruması
- Karantinaya alınan dosyanın SHA-256 hash değeri hesaplanır ve yerel SQLite veritabanına kaydedilir.
- Karantina hedef adı `create_new` ile **atomik olarak rezerve edilir** (zaman damgası + sıra numarası). Aynı adlı iki dosya aynı milisaniyede taşınsa bile biri diğerinin üzerine yazamaz.
- Farklı sürücüler arası taşımada kopya, kaynak silinmeden önce SHA-256 ile doğrulanır.
- Veritabanı kaydı başarısız olursa taşıma geri alınır; karantinada kayıtsız dosya kalmaz.
- Geri yüklemede karantinadaki dosyanın hash'i kayıtla karşılaştırılır; uyuşmazsa geri yükleme durdurulur (`BÜTÜNLÜK HATASI`).
- Orijinal konum da atomik olarak rezerve edilir. Orada aynı isimde bir dosya varsa **üzerine yazılmaz**, kullanıcıya çakışma bildirilir.
- Kalıcı silme yalnızca durumu `Quarantined` olan kayıtlara uygulanır.
- Karantina **disk alanı açmaz**, yalnızca taşır. Alan kalıcı silmeden sonra açılır; arayüz bunu açıkça belirtir.

### 3.5. Kabuk ve WebView Sertleştirmesi
- `open_file` komutu çalıştırılabilir ve betik türlerini (`.exe`, `.msi`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.js`, `.lnk`, `.reg` vb.) **açmaz**. Dosya listesindeki bir tıklama kod çalıştıramaz; bu dosyalar yalnızca Gezgin'de gösterilebilir.
- Üretim derlemesinde katı bir İçerik Güvenlik Politikası (CSP) uygulanır: yalnızca uygulamanın kendi betik/stil dosyaları ve Tauri IPC kanalı izinlidir, harici kaynak yüklenemez.

---

## 4. Sahte Optimizasyon Özelliklerinin Reddi

Diskavo aşağıdaki özellikleri bilinçli olarak **eklememiştir**:
- **Registry Cleaner:** Microsoft resmi yönergelerine göre kayıt defterini rastgele temizlemek performansı artırmaz, sistem bileşenlerinin bozulmasına neden olur.
- **RAM Cleaner / Booster:** Bellekteki sayfaları zorla disk belleğine (pagefile) boşaltarak anlık yalancı boş RAM gösterir; hemen ardından sistem diskten geri okuma yaptığı için yavaşlar.
- **Arka Plan Servisi Kapatıcı:** Windows servislerinin kapatılması güvenlik açıklarına ve güncelleme hatalarına yol açar.
