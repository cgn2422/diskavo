# Diskavo — Windows 10 Kurulum ve İlk Kullanım Kılavuzu

Bu belge, **Diskavo** uygulamasını Windows 10 üzerinde ilk kez kuracak ve çalıştıracak kullanıcılar için hazırlanmıştır.

---

> [!WARNING]
> ### 🛡️ Windows 10 Güvenlik Notu (Destek Sonu Uyarısı)
> Microsoft, Windows 10 Home ve Pro sürümleri için resmi genel desteğini sonlandırmıştır. 
> Diskavo, Windows 10 üzerinde sorunsuz çalışmak üzere yerel olarak optimize edilmiş olmakla birlikte, sistem güvenliğinizi korumak için:
> - İşletim sisteminizi en son güvenlik yamalarıyla güncel tutunuz.
> - Bilinmeyen kaynaklardan indirilen çalıştırılabilir dosyaları (.exe) dikkatle inceleyiniz.
> - Diskavo'nun çevrimdışı çalışma garantisi sayesinde hiçbir veriniz dış ağlara aktarılmaz.

---

## 📋 Sistem Gereksinimleri

- **İşletim Sistemi:** Windows 10 (Sürüm 2004, Derleme 19041 veya daha yenisi) ya da Windows 11 (64-bit).
- **İşlemci:** x86_64 mimarisi (Intel / AMD 64-bit).
- **Bellek (RAM):** En az 512 MB boş bellek.
- **Disk Alanı:** Uygulama için ~20 MB boş alan.
- **WebView2 Çalışma Zamanı:** Windows 10'da varsayılan olarak Microsoft Edge ile birlikte gelir (`Evergreen WebView2 Runtime`).

---

## 🚀 Çalıştırma Yöntemleri

### Yöntem 1: Hazır Derlenmiş Binary ile Doğrudan Çalıştırma (En Kolay)

Diskavo, taşınabilir (portable) bağımsız bir `.exe` olarak çalışabilir:

1. `src-tauri/target/release/diskavo.exe` (veya `src-tauri/target/debug/diskavo.exe`) dosyasını dilediğiniz bir klasöre kopyalayın (örneğin Masaüstü veya `C:\Program Files\Diskavo`).
2. `diskavo.exe` dosyasına çift tıklayarak uygulamayı başlatın.
3. Uygulama herhangi bir kurulum sihirbazı veya internet bağlantısı gerektirmeden hemen açılacaktır.

---

### Yöntem 2: Kaynak Koddan Geliştirici Modunda Çalıştırma veya Yeniden Derleme

Eğer uygulamayı kaynak kodundan kendiniz derlemek veya geliştirmek isterseniz:

#### Gereksinimler:
1. **Node.js:** [https://nodejs.org](https://nodejs.org) (v18 veya daha yeni sürüm)
2. **Rust & Cargo:** [https://rust-lang.org](https://rust-lang.org) (1.80 veya daha yeni sürüm)
3. **C++ Derleme Araçları:** Visual Studio Build Tools (C++ Masaüstü Geliştirme iş yükü)

#### Adım Adım Komutlar:

1. **Çalışma Dizinine Gidin:**
   ```powershell
   cd diskavo
   ```

2. **Arayüz Bağımlılıklarını Kurun:**
   ```powershell
   npm install
   ```

3. **Arayüzü Derleyin:**
   ```powershell
   npm run build
   ```

4. **Testleri Çalıştırın:**
   ```powershell
   cd src-tauri
   cargo test
   cd ..
   ```

5. **Release Sürümünü Derleyin:**
   ```powershell
   cd src-tauri
   cargo build --release
   cd ..
   ```
   Derlenen optimize edilmiş dosya `src-tauri\target\release\diskavo.exe` konumunda üretilecektir.

---

## 🧭 İlk Kullanım Adımları

1. **Genel Bakış Ekranı:**
   - Uygulama açıldığında bilgisayarınıza bağlı tüm sabit ve harici sürücüler listelenir.
   - Sürücünüzün doluluk oranını inceleyebilir ve doğrudan *"Bu Sürücüyü Analiz Et"* düğmesine basabilirsiniz.

2. **Disk Analizi Ekranı:**
   - Dilerseniz *"Gözat"* butonuna basarak yalnızca belirli bir klasörü (örneğin `Downloads` veya `Videolar`) seçebilirsiniz.
   - *"Taramayı Başlat"* butonuna bastığınızda klasör hiyerarşisi taranır; en büyük klasörler listelenir.

3. **Yinelenen Dosyaları Bulma:**
   - *"Yinelenenler"* sekmesinden bir klasör seçip minimum dosya boyutunu belirleyin (örneğin >1 MB).
   - SHA-256 hash kontrolü ile tıpatıp aynı olan dosyaları görün.
   - *"En Yeniyi Koru"* veya *"En Eskiyi Koru"* şablonunu seçerek kopyaları karantinaya taşıyın.

4. **Karantina ve Geri Alma:**
   - Taşınan dosyaları dilediğiniz zaman *"Karantina & Geri Alma"* sekmesinden görebilir, tek tıkla orijinal konumuna geri yükleyebilirsiniz.
