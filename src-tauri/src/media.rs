//! Media (SMTC) and master volume controls for the overlay panel (Windows).

#[cfg(windows)]
mod imp {
    use base64::{engine::general_purpose, Engine as _};
    use serde::Serialize;
    use std::sync::{Mutex, OnceLock};

    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::{Buffer, DataReader, InputStreamOptions};
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
    };

    #[derive(Debug, Clone, Serialize, Default)]
    pub struct MediaState {
        pub has_session: bool,
        pub title: String,
        pub artist: String,
        pub source: String,
        pub status: String, // playing | paused | stopped | changing | opened | closed | unknown
        pub can_play_pause: bool,
        pub can_next: bool,
        pub can_prev: bool,
        pub thumbnail_base64: Option<String>,
        /// Kapak görselinin kimliği; istemci bildiği anahtarı gönderirse görsel tekrar yollanmaz.
        pub thumb_key: String,
        pub volume: u32, // 0..100
        pub muted: bool,
        pub volume_available: bool,
        // timeline (milliseconds, relative to start)
        pub position_ms: i64,
        pub duration_ms: i64,
        pub can_seek: bool,
    }

    fn status_to_str(s: GlobalSystemMediaTransportControlsSessionPlaybackStatus) -> &'static str {
        match s {
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => "playing",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => "paused",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped => "stopped",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Changing => "changing",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Opened => "opened",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed => "closed",
            _ => "unknown",
        }
    }

    fn read_thumbnail_b64(
        thumb: &windows::Storage::Streams::IRandomAccessStreamReference,
    ) -> Option<String> {
        let stream = thumb.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()? as u32;
        if size == 0 || size > 2_000_000 {
            return None;
        }
        let buf = Buffer::Create(size).ok()?;
        let _ = stream
            .ReadAsync(&buf, size, InputStreamOptions::ReadAhead)
            .ok()?
            .join()
            .ok()?;
        let reader = DataReader::FromBuffer(&buf).ok()?;
        let mut bytes = vec![0u8; size as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        if bytes.is_empty() {
            return None;
        }
        let mime = if bytes.starts_with(b"\x89PNG") {
            "image/png"
        } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            "image/jpeg"
        } else {
            "image/jpeg"
        };
        let b64 = general_purpose::STANDARD.encode(&bytes);
        Some(format!("data:{};base64,{}", mime, b64))
    }

    fn thumb_cache() -> &'static Mutex<(String, Option<String>)> {
        static CACHE: OnceLock<Mutex<(String, Option<String>)>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new((String::new(), None)))
    }

    #[allow(clippy::type_complexity)]
    fn get_media_part() -> (bool, String, String, String, String, bool, bool, bool, Option<String>, i64, i64, bool) {
        let empty = (
            false,
            String::new(),
            String::new(),
            String::new(),
            "none".to_string(),
            false,
            false,
            false,
            None,
            0i64,
            0i64,
            false,
        );
        let mgr = match GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
            Ok(op) => match op.join() {
                Ok(m) => m,
                Err(_) => return empty,
            },
            Err(_) => return empty,
        };
        let session = match mgr.GetCurrentSession() {
            Ok(s) => s,
            Err(_) => {
                // Fallback: pick best session from all sessions (some players don't surface as "current").
                let picked = mgr.GetSessions().ok().and_then(|sessions| {
                    let count = sessions.Size().ok().unwrap_or(0);
                    let mut fallback: Option<windows::Media::Control::GlobalSystemMediaTransportControlsSession> = None;
                    for i in 0..count {
                        if let Ok(s) = sessions.GetAt(i) {
                            let playing = s.GetPlaybackInfo().ok()
                                .and_then(|info| info.PlaybackStatus().ok())
                                .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                                .unwrap_or(false);
                            if playing { return Some(s); }
                            if fallback.is_none() { fallback = Some(s); }
                        }
                    }
                    fallback
                });
                match picked {
                    Some(s) => s,
                    None => {
                        if let Ok(mut c) = thumb_cache().lock() { *c = (String::new(), None); }
                        return empty;
                    }
                }
            }
        };

        let source = session
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();

        let (title, artist, thumb_b64) = match session.TryGetMediaPropertiesAsync() {
            Ok(op) => match op.join() {
                Ok(props) => {
                    let title = props.Title().map(|s| s.to_string()).unwrap_or_default();
                    let artist = props.Artist().map(|s| s.to_string()).unwrap_or_default();
                    let key = format!("{source}\n{title}\n{artist}");
                    let cached = thumb_cache().lock().ok().and_then(|c| if c.0 == key { c.1.clone() } else { None });
                    let thumb = if let Some(t) = cached {
                        Some(t)
                    } else {
                        let t = props.Thumbnail().ok().and_then(|th| read_thumbnail_b64(&th));
                        if let Ok(mut c) = thumb_cache().lock() {
                            *c = (key, t.clone());
                        }
                        t
                    };
                    (title, artist, thumb)
                }
                Err(_) => (String::new(), String::new(), None),
            },
            Err(_) => (String::new(), String::new(), None),
        };

        let (status, can_play_pause, can_next, can_prev, can_seek_control) = match session.GetPlaybackInfo() {
            Ok(info) => {
                let st = info
                    .PlaybackStatus()
                    .map(status_to_str)
                    .unwrap_or("unknown")
                    .to_string();
                let controls = info.Controls().ok();
                let (pp, n, p, seek) = if let Some(c) = controls {
                    (
                        c.IsPlayPauseToggleEnabled().unwrap_or(false)
                            || c.IsPauseEnabled().unwrap_or(false)
                            || c.IsPlayEnabled().unwrap_or(false),
                        c.IsNextEnabled().unwrap_or(false),
                        c.IsPreviousEnabled().unwrap_or(false),
                        c.IsPlaybackPositionEnabled().unwrap_or(false),
                    )
                } else {
                    (false, false, false, false)
                };
                (st, pp, n, p, seek)
            }
            Err(_) => ("unknown".to_string(), false, false, false, false),
        };

        let (position_ms, duration_ms) = match session.GetTimelineProperties() {
            Ok(tl) => {
                let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
                let end = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
                let mut pos = tl.Position().map(|t| t.Duration).unwrap_or(0);
                // SMTC konumu "son güncelleme anına" aittir; çalarken geçen süreyi ekle, yoksa konum donuk görünür.
                if status == "playing" {
                    if let Ok(lu) = tl.LastUpdatedTime() {
                        let now_ticks = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| (d.as_nanos() / 100) as i64 + 116_444_736_000_000_000)
                            .unwrap_or(0);
                        let elapsed = now_ticks - lu.UniversalTime;
                        // Saat sapması / eski veri durumunda uç değerleri yok say (0..6 saat).
                        if lu.UniversalTime > 0 && elapsed > 0 && elapsed < 6 * 3600 * 10_000_000 {
                            pos += elapsed;
                        }
                    }
                }
                let dur_ticks = (end - start).max(0);
                let pos_ticks = (pos - start).max(0).min(dur_ticks.max(0));
                (pos_ticks / 10_000, dur_ticks / 10_000)
            }
            Err(_) => (0, 0),
        };
        let can_seek = can_seek_control && duration_ms > 0;

        let has = !(title.is_empty() && artist.is_empty() && status == "closed");
        (
            has || status == "playing" || status == "paused",
            title,
            artist,
            source,
            status,
            can_play_pause,
            can_next,
            can_prev,
            thumb_b64,
            position_ms,
            duration_ms,
            can_seek,
        )
    }

    fn with_endpoint_volume<T>(f: impl FnOnce(&IAudioEndpointVolume) -> Option<T>) -> Option<T> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .ok()?;
            let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None).ok()?;
            f(&endpoint)
        }
    }

    fn get_volume_part() -> (u32, bool, bool) {
        with_endpoint_volume(|ep| unsafe {
            let scalar = ep.GetMasterVolumeLevelScalar().ok()?; // 0.0..1.0
            let muted = ep.GetMute().ok()?.as_bool();
            let vol = (scalar * 100.0).round().clamp(0.0, 100.0) as u32;
            Some((vol, muted, true))
        })
        .unwrap_or((0, false, false))
    }

    pub fn get_state(known_thumb_key: Option<&str>) -> MediaState {
        let (has_session, title, artist, source, status, can_play_pause, can_next, can_prev, thumbnail_base64, position_ms, duration_ms, can_seek) =
            get_media_part();
        let (volume, muted, volume_available) = get_volume_part();
        let thumb_key = thumb_cache().lock().map(|c| c.0.clone()).unwrap_or_default();
        // Aynı kapak zaten istemcide: multi-MB base64'ü her yoklamada IPC'den geçirme.
        let thumbnail_base64 = if !thumb_key.is_empty() && known_thumb_key == Some(thumb_key.as_str()) {
            None
        } else {
            thumbnail_base64
        };
        MediaState {
            has_session,
            title,
            artist,
            source,
            status,
            can_play_pause,
            can_next,
            can_prev,
            thumbnail_base64,
            thumb_key,
            volume,
            muted,
            volume_available,
            position_ms,
            duration_ms,
            can_seek,
        }
    }

    fn with_session<T>(f: impl FnOnce(&windows::Media::Control::GlobalSystemMediaTransportControlsSession) -> Option<T>) -> Result<T, String> {
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| e.to_string())?
            .join()
            .map_err(|e| e.to_string())?;
        let session = match mgr.GetCurrentSession() {
            Ok(s) => s,
            Err(_) => {
                // Fallback: pick playing session, else first available.
                let sessions = mgr.GetSessions().map_err(|e| e.to_string())?;
                let count = sessions.Size().map_err(|e| e.to_string())?;
                let mut fallback: Option<windows::Media::Control::GlobalSystemMediaTransportControlsSession> = None;
                let mut picked: Option<windows::Media::Control::GlobalSystemMediaTransportControlsSession> = None;
                for i in 0..count {
                    if let Ok(s) = sessions.GetAt(i) {
                        let playing = s.GetPlaybackInfo().ok()
                            .and_then(|info| info.PlaybackStatus().ok())
                            .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                            .unwrap_or(false);
                        if playing { picked = Some(s); break; }
                        if fallback.is_none() { fallback = Some(s); }
                    }
                }
                picked.or(fallback).ok_or_else(|| "no active media session".to_string())?
            }
        };
        f(&session).ok_or_else(|| "operation failed".to_string())
    }

    pub fn control(action: &str) -> Result<(), String> {
        with_session(|session| {
            let ok = match action {
                "play_pause" => session.TryTogglePlayPauseAsync().ok()?.join().ok()?,
                "next" => session.TrySkipNextAsync().ok()?.join().ok()?,
                "prev" | "previous" => session.TrySkipPreviousAsync().ok()?.join().ok()?,
                "play" => session.TryPlayAsync().ok()?.join().ok()?,
                "pause" => session.TryPauseAsync().ok()?.join().ok()?,
                _ => return None,
            };
            if ok { Some(()) } else { None }
        })
    }

    pub fn seek(position_ms: i64) -> Result<(), String> {
        let position_ms = position_ms.max(0);
        with_session(|session| {
            let tl = session.GetTimelineProperties().ok()?;
            let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
            let end = tl.EndTime().map(|t| t.Duration).unwrap_or(start);
            let min = tl.MinSeekTime().map(|t| t.Duration).unwrap_or(start);
            let max = tl.MaxSeekTime().map(|t| t.Duration).unwrap_or(end);
            let target = start + position_ms.saturating_mul(10_000);
            let target = target.clamp(min, max);
            let ok = session.TryChangePlaybackPositionAsync(target).ok()?.join().ok()?;
            if ok { Some(()) } else { None }
        })
    }

    pub fn set_volume(level: u32) -> Result<(), String> {
        let level = level.min(100) as f32 / 100.0;
        with_endpoint_volume(|ep| unsafe {
            ep.SetMasterVolumeLevelScalar(level, std::ptr::null()).ok()?;
            Some(())
        })
        .ok_or_else(|| "volume unavailable".to_string())
    }

    pub fn set_mute(muted: bool) -> Result<(), String> {
        with_endpoint_volume(|ep| unsafe {
            ep.SetMute(muted, std::ptr::null()).ok()?;
            Some(())
        })
        .ok_or_else(|| "volume unavailable".to_string())
    }

    pub fn toggle_mute() -> Result<bool, String> {
        with_endpoint_volume(|ep| unsafe {
            let cur = ep.GetMute().ok()?.as_bool();
            let next = !cur;
            ep.SetMute(next, std::ptr::null()).ok()?;
            Some(next)
        })
        .ok_or_else(|| "volume unavailable".to_string())
    }
}

#[cfg(windows)]
pub use imp::MediaState;

#[cfg(not(windows))]
#[derive(Debug, Clone, serde::Serialize, Default)]
pub struct MediaState {
    pub has_session: bool,
    pub title: String,
    pub artist: String,
    pub source: String,
    pub status: String,
    pub can_play_pause: bool,
    pub can_next: bool,
    pub can_prev: bool,
    pub thumbnail_base64: Option<String>,
    pub thumb_key: String,
    pub volume: u32,
    pub muted: bool,
    pub volume_available: bool,
    pub position_ms: i64,
    pub duration_ms: i64,
    pub can_seek: bool,
}

#[cfg(windows)]
#[tauri::command]
pub async fn media_get_state(known_thumb_key: Option<String>) -> Result<MediaState, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(imp::get_state(known_thumb_key.as_deref())))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn media_get_state(_known_thumb_key: Option<String>) -> Result<MediaState, String> {
    Ok(MediaState::default())
}

#[cfg(windows)]
#[tauri::command]
pub async fn media_control(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::control(&action))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn media_control(_action: String) -> Result<(), String> {
    Err("not supported".into())
}

#[cfg(windows)]
#[tauri::command]
pub async fn media_seek(position_ms: i64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::seek(position_ms))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn media_seek(_position_ms: i64) -> Result<(), String> {
    Err("not supported".into())
}

#[cfg(windows)]
#[tauri::command]
pub async fn media_set_volume(level: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::set_volume(level))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn media_set_volume(_level: u32) -> Result<(), String> {
    Err("not supported".into())
}

#[cfg(windows)]
#[tauri::command]
pub async fn media_set_mute(muted: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || imp::set_mute(muted))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn media_set_mute(_muted: bool) -> Result<(), String> {
    Err("not supported".into())
}

#[cfg(windows)]
#[tauri::command]
pub async fn media_toggle_mute() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(imp::toggle_mute)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn media_toggle_mute() -> Result<bool, String> {
    Err("not supported".into())
}
