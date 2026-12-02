//! Encrypted password vault.
//!
//! Storage: `vault.dat` in app data dir — Argon2id salt | AES-256-GCM nonce | ciphertext.
//! If a master password is set, the key is derived from it; otherwise a random
//! key is generated once and stored in Windows Credential Manager via `keyring`.
//! The decrypted entries are held in memory only while the vault is unlocked.

use std::sync::{Mutex, OnceLock};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm,
};
use argon2::{Argon2, Params, Algorithm, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct VaultEntry {
    pub id: String,
    pub title: String,
    pub username: String,
    pub password: String,
    pub url: String,
    pub notes: String,
}

struct Unlocked {
    key: [u8; 32],
    salt: [u8; 16],
    entries: Vec<VaultEntry>,
}

static STATE: OnceLock<Mutex<Option<Unlocked>>> = OnceLock::new();

fn state() -> &'static Mutex<Option<Unlocked>> {
    STATE.get_or_init(|| Mutex::new(None))
}

fn vault_path() -> std::path::PathBuf {
    crate::appdirs::roaming_dir().join("vault.dat")
}

const NONCE_LEN: usize = 12;
const SALT_LEN: usize = 16;

fn app_data_dir() -> std::path::PathBuf {
    crate::appdirs::roaming_dir()
}

fn derive_key(password: &str, salt: &[u8; SALT_LEN]) -> [u8; 32] {
    let params = Params::new(19_456, 2, 1, Some(32)).unwrap();
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2.hash_password_into(password.as_bytes(), salt, &mut out).unwrap();
    out
}

fn random_key() -> [u8; 32] {
    let mut k = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut k);
    k
}

fn encrypt(key: &[u8; 32], plaintext: &[u8]) -> ([u8; NONCE_LEN], Vec<u8>) {
    let cipher = Aes256Gcm::new_from_slice(key).unwrap();
    let mut nonce = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce);
    let ct = cipher.encrypt((&nonce).into(), plaintext).expect("encrypt");
    (nonce, ct)
}

fn decrypt(key: &[u8; 32], nonce: &[u8; NONCE_LEN], ciphertext: &[u8]) -> Option<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt((nonce).into(), ciphertext).ok()
}

/// Read the vault file if it exists.
fn read_vault_file() -> Option<([u8; SALT_LEN], [u8; NONCE_LEN], Vec<u8>)> {
    let p = vault_path();
    let data = std::fs::read(&p).ok()?;
    if data.len() < SALT_LEN + NONCE_LEN + 1 { return None; }
    let salt: [u8; SALT_LEN] = data[..SALT_LEN].try_into().ok()?;
    let nonce: [u8; NONCE_LEN] = data[SALT_LEN..SALT_LEN + NONCE_LEN].try_into().ok()?;
    let ct = data[SALT_LEN + NONCE_LEN..].to_vec();
    Some((salt, nonce, ct))
}

fn write_vault_file(salt: &[u8; SALT_LEN], nonce: &[u8; NONCE_LEN], ciphertext: &[u8]) {
    let dir = app_data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let mut out = Vec::with_capacity(SALT_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(salt);
    out.extend_from_slice(nonce);
    out.extend_from_slice(ciphertext);
    let _ = std::fs::write(vault_path(), out);
}

fn persist_unlocked(u: &Unlocked) {
    let json = serde_json::to_vec(&u.entries).unwrap_or_default();
    let (nonce, ct) = encrypt(&u.key, &json);
    write_vault_file(&u.salt, &nonce, &ct);
}

/// Key for when there is no master password (random key in Windows Credential Manager).
fn keyring_get_or_create_key() -> Result<[u8; 32], String> {
    let entry = keyring::Entry::new("deep-clean", "vault-key").map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(encoded) => {
            let bytes = B64.decode(encoded).map_err(|e| e.to_string())?;
            let mut key = [0u8; 32];
            if bytes.len() == 32 { key.copy_from_slice(&bytes); Ok(key) }
            else { Err("vault key has unexpected size".into()) }
        }
        Err(keyring::Error::NoEntry) => {
            let key = random_key();
            entry.set_password(&B64.encode(key)).map_err(|e| e.to_string())?;
            Ok(key)
        }
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn vault_status() -> serde_json::Value {
    let unlocked = state().lock().unwrap_or_else(|e| e.into_inner()).is_some();
    let file_exists = vault_path().is_file();
    let has_master = if file_exists { true } else { false };
    serde_json::json!({ "unlocked": unlocked, "file_exists": file_exists, "has_master": has_master })
}

#[tauri::command]
pub fn vault_unlock(master: Option<String>) -> Result<Vec<VaultEntry>, String> {
    let (salt, nonce, ct) = match read_vault_file() {
        Some(v) => v,
        None => {
            // First run: unlock with empty vault using keyring key.
            let key = keyring_get_or_create_key()?;
            let salt = [0u8; SALT_LEN];
            let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
            *s = Some(Unlocked { key, salt, entries: Vec::new() });
            return Ok(Vec::new());
        }
    };

    let key = if master.is_some() {
        derive_key(master.as_deref().unwrap_or(""), &salt)
    } else {
        keyring_get_or_create_key()?
    };

    let json = decrypt(&key, &nonce, &ct).ok_or_else(|| "Şifre çözülemedi. Ana parola yanlış olabilir.".to_string())?;
    let entries: Vec<VaultEntry> = serde_json::from_slice(&json).map_err(|e| e.to_string())?;
    let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
    *s = Some(Unlocked { key, salt, entries: entries.clone() });
    Ok(entries)
}

#[tauri::command]
pub fn vault_lock() {
    let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
    *s = None;
}

#[tauri::command]
pub fn vault_list() -> Result<Vec<VaultEntry>, String> {
    let s = state().lock().unwrap_or_else(|e| e.into_inner());
    s.as_ref().map(|u| u.entries.clone()).ok_or_else(|| "Kasa kilitli".to_string())
}

fn gen_string(len: usize) -> String {
    let charset: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+";
    let mut rng = rand::thread_rng();
    (0..len).map(|_| charset[(rng.next_u32() as usize) % charset.len()] as char).collect()
}

#[tauri::command]
pub fn vault_generate(length: Option<usize>) -> String {
    gen_string(length.unwrap_or(20).clamp(8, 64))
}

#[tauri::command]
pub fn vault_add(entry: VaultEntry) -> Result<Vec<VaultEntry>, String> {
    let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
    let u = s.as_mut().ok_or_else(|| "Kasa kilitli".to_string())?;
    u.entries.push(entry);
    persist_unlocked(u);
    Ok(u.entries.clone())
}

#[tauri::command]
pub fn vault_update(entry: VaultEntry) -> Result<Vec<VaultEntry>, String> {
    let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
    let u = s.as_mut().ok_or_else(|| "Kasa kilitli".to_string())?;
    match u.entries.iter_mut().find(|e| e.id == entry.id) {
        Some(slot) => *slot = entry,
        None => return Err("Kayıt bulunamadı".to_string()),
    }
    persist_unlocked(u);
    Ok(u.entries.clone())
}

#[tauri::command]
pub fn vault_remove(id: String) -> Result<Vec<VaultEntry>, String> {
    let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
    let u = s.as_mut().ok_or_else(|| "Kasa kilitli".to_string())?;
    u.entries.retain(|e| e.id != id);
    persist_unlocked(u);
    Ok(u.entries.clone())
}

/// Decrypt with new master when the user sets one; fail if wrong.
#[tauri::command]
pub fn vault_set_master(new_master: Option<String>, current_master: Option<String>) -> Result<(), String> {
    match read_vault_file() {
        Some((salt, nonce, ct)) => {
            // Need to decrypt with current master (or keyring if none stored).
            let current_key = if current_master.is_some() {
                derive_key(current_master.as_deref().unwrap_or(""), &salt)
            } else {
                keyring_get_or_create_key()?
            };
            let json = decrypt(&current_key, &nonce, &ct).ok_or_else(|| "Mevcut ana parola yanlış".to_string())?;
            let entries: Vec<VaultEntry> = serde_json::from_slice(&json).map_err(|e| e.to_string())?;

            let new_salt = if let Some(_) = &new_master {
                let mut s = [0u8; SALT_LEN];
                rand::thread_rng().fill_bytes(&mut s);
                s
            } else {
                salt
            };
            let new_key = match &new_master {
                Some(p) => derive_key(p, &new_salt),
                None => keyring_get_or_create_key()?,
            };
            let new_json = serde_json::to_vec(&entries).unwrap_or_default();
            let (nonce, ct) = encrypt(&new_key, &new_json);
            write_vault_file(&new_salt, &nonce, &ct);
            let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
            *s = Some(Unlocked { key: new_key, salt: new_salt, entries });
            Ok(())
        }
        None => {
            // First master assignment: keep entries (if any) encrypted under new key.
            let mut s = state().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(u) = s.as_mut() {
                let new_salt = if new_master.is_some() {
                    let mut s2 = [0u8; SALT_LEN];
                    rand::thread_rng().fill_bytes(&mut s2);
                    s2
                } else {
                    u.salt // reuse any salt (was zeros)
                };
                u.salt = new_salt;
                u.key = match &new_master {
                    Some(p) => derive_key(p, &new_salt),
                    None => keyring_get_or_create_key()?,
                };
                persist_unlocked(u);
            }
            Ok(())
        }
    }
}

#[tauri::command]
pub fn vault_export(path: String) -> Result<(), String> {
    let s = state().lock().unwrap_or_else(|e| e.into_inner());
    let u = s.as_ref().ok_or_else(|| "Kasa kilitli".to_string())?;
    let json = serde_json::to_vec(&u.entries).map_err(|e| e.to_string())?;
    let (nonce, ct) = encrypt(&u.key, &json);
    let mut out = Vec::with_capacity(SALT_LEN + NONCE_LEN + ct.len());
    out.extend_from_slice(&u.salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    std::fs::write(&path, out).map_err(|e| e.to_string())
}
