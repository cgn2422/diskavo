//! Uygulama başına ses mikseri (WASAPI oturumları).
//!
//! Varsayılan çıkış aygıtındaki ses oturumlarını çalıştırılabilir dosya adına göre gruplar; her grup için
//! ses düzeyi, sessize alma ve anlık ses tepe değeri (çalıyor mu) sunar. COM her çağrıda ayrı bir
//! thread'de başlatılır; kalıcı durum tutulmaz, panel kapalıyken hiçbir iş yapılmaz.

use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MixerApp {
    /// Küçük harfli exe adı (kimlik)
    pub key: String,
    /// Gösterim adı (`.exe` olmadan)
    pub name: String,
    pub pids: Vec<u32>,
    /// 0-100
    pub volume: u32,
    pub muted: bool,
    /// 0-100 anlık ses tepe değeri
    pub peak: u32,
    /// Oturum etkin (ses çıkarıyor ya da çıkarmaya hazır)
    pub active: bool,
    pub system_sounds: bool,
}

/// Ham oturum (WASAPI'den bağımsız; birim testi için).
#[derive(Debug, Clone)]
pub struct RawSession {
    pub pid: u32,
    pub exe: String,
    pub volume: f32,
    pub muted: bool,
    pub peak: f32,
    pub active: bool,
    pub system_sounds: bool,
}

pub fn display_name(exe: &str) -> String {
    let base = exe.rsplit(['\\', '/']).next().unwrap_or(exe);
    let stem = base.strip_suffix(".exe").or_else(|| base.strip_suffix(".EXE")).unwrap_or(base);
    let mut c = stem.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// Aynı uygulamanın oturumlarını birleştirir (Chrome'un sekmeleri gibi). Ses düzeyi: en yüksek; sessiz: hepsi sessizse.
pub fn group_sessions(raw: &[RawSession]) -> Vec<MixerApp> {
    let mut map: HashMap<String, MixerApp> = HashMap::new();
    for s in raw {
        let key = if s.system_sounds { "#system".to_string() } else { s.exe.rsplit(['\\', '/']).next().unwrap_or(&s.exe).to_ascii_lowercase() };
        if key.is_empty() {
            continue;
        }
        let vol = (s.volume * 100.0).round().clamp(0.0, 100.0) as u32;
        let peak = (s.peak * 100.0).round().clamp(0.0, 100.0) as u32;
        let e = map.entry(key.clone()).or_insert_with(|| MixerApp {
            name: if s.system_sounds { "Sistem sesleri".into() } else { display_name(&s.exe) },
            key,
            pids: Vec::new(),
            volume: 0,
            muted: true,
            peak: 0,
            active: false,
            system_sounds: s.system_sounds,
        });
        if s.pid != 0 && !e.pids.contains(&s.pid) {
            e.pids.push(s.pid);
        }
        e.volume = e.volume.max(vol);
        e.muted = e.muted && s.muted;
        e.peak = e.peak.max(peak);
        e.active = e.active || s.active;
    }
    let mut v: Vec<MixerApp> = map.into_values().collect();
    // Çalanlar üstte, sonra ada göre
    v.sort_by(|a, b| b.peak.cmp(&a.peak).then(b.active.cmp(&a.active)).then(a.key.cmp(&b.key)));
    v
}

/// Şu an ses çıkaran uygulamaların exe adları (Oyun Modu bunlara dokunmaz).
pub fn audible_keys(apps: &[MixerApp]) -> Vec<String> {
    apps.iter().filter(|a| !a.system_sounds && (a.peak >= 1 || (a.active && !a.muted))).map(|a| a.key.clone()).collect()
}

#[cfg(windows)]
mod wasapi {
    use super::RawSession;
    use windows::core::Interface;
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn exe_of(pid: u32) -> String {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 520];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len) != 0;
            CloseHandle(h);
            if ok { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() }
        }
    }

    fn manager() -> Option<IAudioSessionManager2> {
        unsafe {
            let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let dev = en.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
            dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None).ok()
        }
    }

    /// Her oturum için (ham veri, ses arayüzü). Arayüz, ses/sessiz ayarı için kullanılır.
    fn each_session(mut f: impl FnMut(RawSession, &ISimpleAudioVolume)) {
        unsafe {
            let _guard = ComGuard(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
            let Some(mgr) = manager() else { return };
            let Ok(list) = mgr.GetSessionEnumerator() else { return };
            let n = list.GetCount().unwrap_or(0);
            for i in 0..n {
                let Ok(ctl) = list.GetSession(i) else { continue };
                let Ok(c2) = ctl.cast::<IAudioSessionControl2>() else { continue };
                let Ok(vol) = ctl.cast::<ISimpleAudioVolume>() else { continue };
                let system_sounds = c2.IsSystemSoundsSession().0 == 0; // S_OK => sistem sesleri
                let pid = c2.GetProcessId().unwrap_or(0);
                let exe = if system_sounds { String::new() } else { exe_of(pid) };
                if !system_sounds && exe.is_empty() {
                    continue;
                }
                let volume = vol.GetMasterVolume().unwrap_or(1.0);
                let muted = vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
                let peak = ctl.cast::<IAudioMeterInformation>().ok().and_then(|m| m.GetPeakValue().ok()).unwrap_or(0.0);
                let active = ctl.GetState().map(|s| s == AudioSessionStateActive).unwrap_or(false);
                f(RawSession { pid, exe, volume, muted, peak, active, system_sounds }, &vol);
            }
        }
    }

    pub fn list() -> Vec<RawSession> {
        let mut out = Vec::new();
        each_session(|s, _| out.push(s));
        out
    }

    /// `key` eşleşen tüm oturumlara uygular. Etkilenen oturum sayısını döner.
    pub fn apply(key: &str, volume: Option<f32>, mute: Option<bool>) -> usize {
        let mut n = 0;
        each_session(|s, vol| {
            let k = if s.system_sounds { "#system".to_string() } else { s.exe.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase() };
            if k != key {
                return;
            }
            unsafe {
                if let Some(v) = volume {
                    let _ = vol.SetMasterVolume(v.clamp(0.0, 1.0), std::ptr::null());
                }
                if let Some(m) = mute {
                    let _ = vol.SetMute(m, std::ptr::null());
                }
            }
            n += 1;
        });
        n
    }
}

#[cfg(not(windows))]
mod wasapi {
    use super::RawSession;
    pub fn list() -> Vec<RawSession> { Vec::new() }
    pub fn apply(_: &str, _: Option<f32>, _: Option<bool>) -> usize { 0 }
}

/// Dahili kullanım (Oyun Modu): şu an ses çıkaran uygulamalar.
pub fn audible_now() -> Vec<String> {
    audible_keys(&group_sessions(&wasapi::list()))
}

#[tauri::command]
pub async fn mixer_list() -> Vec<MixerApp> {
    tauri::async_runtime::spawn_blocking(|| group_sessions(&wasapi::list())).await.unwrap_or_default()
}

/// `volume` 0-100. Uygulamanın tüm oturumlarına uygulanır.
#[tauri::command]
pub async fn mixer_set_volume(key: String, volume: u32) -> usize {
    let v = volume.min(100) as f32 / 100.0;
    tauri::async_runtime::spawn_blocking(move || wasapi::apply(&key, Some(v), None)).await.unwrap_or(0)
}

#[tauri::command]
pub async fn mixer_set_mute(key: String, muted: bool) -> usize {
    tauri::async_runtime::spawn_blocking(move || wasapi::apply(&key, None, Some(muted))).await.unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rs(pid: u32, exe: &str, vol: f32, muted: bool, peak: f32, active: bool) -> RawSession {
        RawSession { pid, exe: exe.into(), volume: vol, muted, peak, active, system_sounds: false }
    }

    #[test]
    fn merges_sessions_of_same_exe() {
        let raw = vec![
            rs(1, r"C:\Apps\Chrome\chrome.exe", 0.5, true, 0.0, false),
            rs(2, r"C:\Apps\Chrome\chrome.exe", 0.8, false, 0.4, true),
            rs(3, r"C:\Apps\spotify.exe", 1.0, false, 0.0, true),
        ];
        let g = group_sessions(&raw);
        assert_eq!(g.len(), 2);
        let c = g.iter().find(|a| a.key == "chrome.exe").unwrap();
        assert_eq!(c.volume, 80);
        assert!(!c.muted, "biri açıksa grup sessiz değil");
        assert_eq!(c.peak, 40);
        assert_eq!(c.pids.len(), 2);
        assert_eq!(c.name, "Chrome");
        assert_eq!(g[0].key, "chrome.exe", "çalan üstte");
    }

    #[test]
    fn system_sounds_are_separate() {
        let mut s = rs(0, "", 0.3, false, 0.0, false);
        s.system_sounds = true;
        let g = group_sessions(&[s]);
        assert_eq!(g[0].key, "#system");
        assert!(g[0].system_sounds);
    }

    #[test]
    fn audible_filters_silent_and_muted() {
        let g = group_sessions(&[
            rs(1, "a.exe", 1.0, false, 0.3, true),
            rs(2, "b.exe", 1.0, false, 0.0, true),
            rs(3, "c.exe", 1.0, true, 0.0, true),
            rs(4, "d.exe", 1.0, false, 0.0, false),
        ]);
        let k = audible_keys(&g);
        assert!(k.contains(&"a.exe".to_string()));
        assert!(k.contains(&"b.exe".to_string()), "etkin, sessize alınmamış oturum korunur");
        assert!(!k.contains(&"c.exe".to_string()));
        assert!(!k.contains(&"d.exe".to_string()));
    }

    #[test]
    fn display_name_cleans_path() {
        assert_eq!(display_name(r"C:\x\vlc.exe"), "Vlc");
        assert_eq!(display_name("Discord.EXE"), "Discord");
    }

    /// Salt-okunur: gerçek WASAPI çağrısı çökmeden döner (sesi değiştirmez).
    #[cfg(windows)]
    #[test]
    fn wasapi_list_does_not_crash() {
        let _ = group_sessions(&wasapi::list());
    }
}
