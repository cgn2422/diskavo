//! İnternet hız testi — Cloudflare test uç noktalarıyla (speed.cloudflare.com).
//!
//! Uygulamanın geri kalanı ağsız çalışır; yalnızca Hız Testi sayfası internete çıkar.
//! Test, hız test sitelerindeki gibi canlıdır: ping örnekleri, ardından birkaç paralel bağlantıyla süreli
//! indirme ve yükleme. Anlık hız `speedtest-progress` olayıyla arayüze akar. Sonuçlar "yaklaşık" değerdir:
//! sunucuya, saate ve bağlantıya göre değişir.

use std::collections::VecDeque;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

static RUNNING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

const BASE: &str = "https://speed.cloudflare.com";
const PING_SAMPLES: usize = 10;
const DOWNLOAD_SECS: f64 = 10.0;
const UPLOAD_SECS: f64 = 8.0;
const DOWNLOAD_WORKERS: usize = 4;
const UPLOAD_WORKERS: usize = 3;
/// Hızlanma (TCP yavaş başlangıç) süresi: sonuca katılmaz.
const RAMP_SECS: f64 = 1.5;

#[derive(Clone, Serialize)]
pub struct SpeedTestResult {
    pub ping_ms: f64,
    pub jitter_ms: f64,
    pub download_mbps: f64,
    pub upload_mbps: f64,
    pub server: String,
    /// Ağ numarası (ör. "AS12978"); alınamazsa boş
    pub isp: Option<String>,
    pub city: Option<String>,
    pub country: Option<String>,
    /// Cloudflare veri merkezi kodu (ör. "IST")
    pub colo: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct SpeedProgress {
    /// "ping" | "download" | "upload"
    pub phase: String,
    /// Anlık (son ~1 sn) hız; ping evresinde 0
    pub mbps: f64,
    /// Ping evresinde son örnek
    pub ping_ms: Option<f64>,
    /// Evrenin ilerlemesi 0..1
    pub progress: f64,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(15))
        .timeout_write(Duration::from_secs(15))
        .build()
}

fn emit(app: &AppHandle, phase: &str, mbps: f64, ping_ms: Option<f64>, progress: f64) {
    let _ = app.emit("speedtest-progress", SpeedProgress { phase: phase.to_string(), mbps, ping_ms, progress: progress.clamp(0.0, 1.0) });
}

fn cancelled() -> String { "cancelled".to_string() }

fn ping_once(agent: &ureq::Agent) -> Result<f64, String> {
    let start = Instant::now();
    // __down?bytes=0 = yalnızca gidiş-dönüş
    agent
        .get(&format!("{BASE}/__down?bytes=0"))
        .call()
        .map_err(|e| crate::i18n::t(&format!("Ping isteği başarısız: {}", e), &format!("Ping request failed: {}", e)))?;
    Ok(start.elapsed().as_secs_f64() * 1000.0)
}

/// Ping: ortanca örnek; jitter: ardışık örnekler arası ortalama fark.
fn run_ping(app: &AppHandle) -> Result<(f64, f64), String> {
    let agent = agent();
    let _ = ping_once(&agent); // bağlantıyı ısıt (TLS el sıkışması sonuca girmesin)
    let mut samples: Vec<f64> = Vec::with_capacity(PING_SAMPLES);
    for i in 0..PING_SAMPLES {
        if CANCEL.load(Ordering::SeqCst) { return Err(cancelled()); }
        let ms = ping_once(&agent)?;
        samples.push(ms);
        emit(app, "ping", 0.0, Some(ms), (i + 1) as f64 / PING_SAMPLES as f64);
        std::thread::sleep(Duration::from_millis(90));
    }
    let mut sorted = samples.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = sorted[sorted.len() / 2];
    let jitter = samples.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>() / (samples.len().saturating_sub(1)).max(1) as f64;
    Ok((median, jitter))
}

/// Süreli ölçüm: `workers` iş parçacığı `work`'ü döngüde çalıştırır ve ortak sayaca bayt ekler.
/// Örnekleyici 120 ms'de bir son 1 sn'lik pencereden anlık hızı yayar; sonuç, hızlanma payı atıldıktan sonraki ortalamadır.
fn measure<F>(app: &AppHandle, phase: &str, secs: f64, workers: usize, work: F) -> Result<f64, String>
where
    F: Fn(&ureq::Agent, &AtomicU64, &AtomicBool) -> Result<(), ()> + Send + Sync + 'static,
{
    let counter = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let work = Arc::new(work);
    for _ in 0..workers {
        let (c, s, w) = (counter.clone(), stop.clone(), work.clone());
        std::thread::spawn(move || {
            let ag = agent();
            while !s.load(Ordering::SeqCst) {
                if w(&ag, &c, &s).is_err() && !s.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        });
    }

    let start = Instant::now();
    let mut samples: Vec<(f64, u64)> = vec![(0.0, 0)];
    let mut window: VecDeque<(f64, u64)> = VecDeque::new();
    window.push_back((0.0, 0));
    loop {
        std::thread::sleep(Duration::from_millis(120));
        let t = start.elapsed().as_secs_f64();
        let b = counter.load(Ordering::SeqCst);
        if CANCEL.load(Ordering::SeqCst) {
            stop.store(true, Ordering::SeqCst);
            return Err(cancelled());
        }
        samples.push((t, b));
        window.push_back((t, b));
        while window.len() > 2 && t - window.front().map(|x| x.0).unwrap_or(t) > 1.0 { window.pop_front(); }
        let (t0, b0) = *window.front().unwrap_or(&(0.0, 0));
        let inst = if t > t0 { (b - b0) as f64 * 8.0 / (t - t0) / 1_000_000.0 } else { 0.0 };
        emit(app, phase, inst, None, t / secs);
        if t >= secs { break; }
        if t > 5.0 && b == 0 {
            stop.store(true, Ordering::SeqCst);
            return Err(crate::i18n::t("Sunucudan veri alınamadı; internet bağlantını kontrol et.", "No data received from the server; check your internet connection."));
        }
    }
    stop.store(true, Ordering::SeqCst);

    let (t_end, b_end) = *samples.last().unwrap_or(&(0.0, 0));
    let (t_ramp, b_ramp) = samples.iter().find(|s| s.0 >= RAMP_SECS).copied().unwrap_or((0.0, 0));
    let (dt, db) = if t_end - t_ramp >= 1.0 { (t_end - t_ramp, b_end - b_ramp) } else { (t_end, b_end) };
    Ok(db as f64 * 8.0 / dt.max(0.001) / 1_000_000.0)
}

fn download_worker(ag: &ureq::Agent, counter: &AtomicU64, stop: &AtomicBool) -> Result<(), ()> {
    let resp = ag.get(&format!("{BASE}/__down?bytes=25000000")).call().map_err(|_| ())?;
    let mut reader = resp.into_reader();
    let mut buf = [0u8; 65536];
    loop {
        if stop.load(Ordering::SeqCst) { return Ok(()); }
        match reader.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) => { counter.fetch_add(n as u64, Ordering::SeqCst); }
            Err(_) => return Err(()),
        }
    }
}

/// Sıfır baytlar üreten, okundukça sayaca ekleyen gövde.
struct CountingZeros<'a> {
    left: usize,
    counter: &'a AtomicU64,
    stop: &'a AtomicBool,
}

impl Read for CountingZeros<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.stop.load(Ordering::SeqCst) { return Err(std::io::Error::new(std::io::ErrorKind::Other, "stopped")); }
        let n = self.left.min(buf.len()).min(16 * 1024);
        buf[..n].fill(0);
        self.left -= n;
        self.counter.fetch_add(n as u64, Ordering::SeqCst);
        Ok(n)
    }
}

fn upload_worker(ag: &ureq::Agent, counter: &AtomicU64, stop: &AtomicBool) -> Result<(), ()> {
    const BODY: usize = 6 * 1024 * 1024;
    let body = CountingZeros { left: BODY, counter, stop };
    ag.post(&format!("{BASE}/__up"))
        .set("Content-Type", "application/octet-stream")
        .set("Content-Length", &BODY.to_string())
        .send(body)
        .map(|_| ())
        .map_err(|_| ())
}

/// Yanıt başlıklarından konum ve ağ bilgisi (speedtest sitelerindeki "sunucu" satırı). `/meta` uç noktası uygulamaya
/// boş döndüğü için `__down` yanıtının `colo`/`city`/`country`/`asn` başlıkları kullanılır. IP adresi alınmaz ve saklanmaz.
fn fetch_meta() -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let agent = agent();
    let Ok(resp) = agent.get(&format!("{BASE}/__down?bytes=0")).call() else { return (None, None, None, None) };
    let h = |k: &str| resp.header(k).filter(|x| !x.is_empty()).map(|x| x.to_string());
    (h("asn").map(|a| format!("AS{a}")), h("city"), h("country"), h("colo"))
}

fn run_blocking(app: &AppHandle) -> Result<SpeedTestResult, String> {
    CANCEL.store(false, Ordering::SeqCst);
    let (isp, city, country, colo) = fetch_meta();
    let (ping_ms, jitter_ms) = run_ping(app)?;
    let download_mbps = measure(app, "download", DOWNLOAD_SECS, DOWNLOAD_WORKERS, download_worker)?;
    let upload_mbps = measure(app, "upload", UPLOAD_SECS, UPLOAD_WORKERS, upload_worker)?;
    let r1 = |x: f64| (x * 10.0).round() / 10.0;
    Ok(SpeedTestResult {
        ping_ms: r1(ping_ms),
        jitter_ms: r1(jitter_ms),
        download_mbps: r1(download_mbps),
        upload_mbps: r1(upload_mbps),
        server: "speed.cloudflare.com".to_string(),
        isp,
        city,
        country,
        colo,
    })
}

struct RunGuard;
impl Drop for RunGuard {
    fn drop(&mut self) { RUNNING.store(false, Ordering::SeqCst); }
}

#[tauri::command]
pub async fn run_speed_test(app: AppHandle) -> Result<SpeedTestResult, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err(crate::i18n::t("Hız testi zaten çalışıyor.", "A speed test is already running."));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = RunGuard;
        run_blocking(&app)
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Hız testi başlatılamadı: {}", e), &format!("Speed test could not be started: {}", e)))?
}

#[tauri::command]
pub fn cancel_speed_test() {
    CANCEL.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zeros_body_counts_and_stops() {
        let counter = AtomicU64::new(0);
        let stop = AtomicBool::new(false);
        let mut body = CountingZeros { left: 100_000, counter: &counter, stop: &stop };
        let mut total = 0;
        let mut buf = [1u8; 4096];
        loop {
            let n = body.read(&mut buf).unwrap();
            if n == 0 { break; }
            assert!(buf[..n].iter().all(|b| *b == 0));
            total += n;
        }
        assert_eq!(total, 100_000);
        assert_eq!(counter.load(Ordering::SeqCst), 100_000);
        stop.store(true, Ordering::SeqCst);
        let mut body2 = CountingZeros { left: 10, counter: &counter, stop: &stop };
        assert!(body2.read(&mut buf).is_err());
    }
}
