use std::ffi::{OsStr, OsString};
use std::io;
use std::mem::{offset_of, size_of, zeroed};
use std::os::windows::ffi::OsStringExt;
use std::path::Path;
use std::ptr;

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_CANCELLED, ERROR_MORE_DATA, ERROR_NO_MORE_FILES,
    ERROR_NOT_ALL_ASSIGNED, HANDLE, INVALID_HANDLE_VALUE, LUID,
};
use windows_sys::Win32::Security::{
    AdjustTokenPrivileges, GetTokenInformation, LookupPrivilegeValueW, TokenElevation,
    LUID_AND_ATTRIBUTES, SE_BACKUP_NAME, SE_PRIVILEGE_ENABLED, TOKEN_ADJUST_PRIVILEGES,
    TOKEN_ELEVATION, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FileIdBothDirectoryInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_BOTH_DIR_INFO, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows_sys::Win32::UI::Shell::{
    ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

const BUFFER_INITIAL: usize = 256 * 1024;
const BUFFER_MAX: usize = 8 * 1024 * 1024;
const WINDOWS_TO_UNIX_EPOCH_SECONDS: i64 = 11_644_473_600;

#[derive(Clone, Debug)]
pub struct BackupEntry {
    pub name: OsString,
    pub is_dir: bool,
    pub is_reparse: bool,
    pub is_readonly: bool,
    pub size: u64,
    pub modified_timestamp: u64,
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                CloseHandle(self.0);
            }
        }
    }
}

fn to_wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);
    wide
}

fn to_extended_path(path: &Path) -> io::Result<Vec<u16>> {
    use std::os::windows::ffi::OsStrExt;

    if !path.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Yol mutlak değil",
        ));
    }

    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    let is_unc = wide.len() >= 2 && wide[0] == b'\\' as u16 && wide[1] == b'\\' as u16;
    let already_extended =
        is_unc && wide.len() >= 4 && wide[2] == b'?' as u16 && wide[3] == b'\\' as u16;

    if already_extended {
        return Ok(to_wide(path));
    }

    let mut out: Vec<u16> = Vec::with_capacity(wide.len() + 8);
    if is_unc {
        out.extend(r"\\?\UNC\".encode_utf16());
        out.extend_from_slice(&wide[2..]);
    } else {
        out.extend(r"\\?\".encode_utf16());
        out.extend_from_slice(&wide);
    }
    out.push(0);
    Ok(out)
}

pub fn read_dir_backup(path: &Path) -> io::Result<Vec<BackupEntry>> {
    let wide = to_extended_path(path)?;
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            ptr::null_mut(),
        )
    };

    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let handle = OwnedHandle(handle);

    let mut entries = Vec::new();
    let mut buffer = vec![0u8; BUFFER_INITIAL];

    loop {
        let ok = unsafe {
            GetFileInformationByHandleEx(
                handle.0,
                FileIdBothDirectoryInfo,
                buffer.as_mut_ptr() as *mut _,
                buffer.len() as u32,
            )
        };

        if ok != 0 {
            unsafe { parse_entries(&buffer, &mut entries) };
            break;
        }

        let err = unsafe { GetLastError() };
        match err {
            ERROR_NO_MORE_FILES => break,
            ERROR_MORE_DATA => {
                unsafe { parse_entries(&buffer, &mut entries) };
                if buffer.len() >= BUFFER_MAX {
                    return Err(io::Error::from_raw_os_error(err as i32));
                }
                let new_len = (buffer.len() * 4).min(BUFFER_MAX);
                buffer.resize(new_len, 0);
            }
            other => return Err(io::Error::from_raw_os_error(other as i32)),
        }
    }

    Ok(entries)
}

unsafe fn parse_entries(buffer: &[u8], entries: &mut Vec<BackupEntry>) {
    let name_field_offset = offset_of!(FILE_ID_BOTH_DIR_INFO, FileName);
    let mut offset = 0usize;

    while offset + size_of::<FILE_ID_BOTH_DIR_INFO>() <= buffer.len() {
        let info =
            ptr::read_unaligned(buffer.as_ptr().add(offset) as *const FILE_ID_BOTH_DIR_INFO);

        let name_offset = offset + name_field_offset;
        let name_len = info.FileNameLength as usize / 2;
        if name_offset + name_len * 2 <= buffer.len() {
            let name_slice =
                std::slice::from_raw_parts(buffer.as_ptr().add(name_offset) as *const u16, name_len);
            let name = OsString::from_wide(name_slice);

            if name != *OsStr::new(".") && name != *OsStr::new("..") {
                let is_dir = info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
                entries.push(BackupEntry {
                    name: name.clone(),
                    is_dir,
                    is_reparse: info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0,
                    is_readonly: info.FileAttributes & FILE_ATTRIBUTE_READONLY != 0,
                    size: if is_dir {
                        0
                    } else {
                        info.EndOfFile.max(0) as u64
                    },
                    modified_timestamp: (info.LastWriteTime / 10_000_000
                        - WINDOWS_TO_UNIX_EPOCH_SECONDS)
                        .max(0) as u64,
                });
            }
        }

        if info.NextEntryOffset == 0 {
            break;
        }
        let next = offset + info.NextEntryOffset as usize;
        if next <= offset {
            break;
        }
        offset = next;
    }
}

pub fn is_elevated() -> bool {
    unsafe {
        let mut token: HANDLE = ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }
        let token = OwnedHandle(token);

        let mut elevation: TOKEN_ELEVATION = zeroed();
        let mut returned: u32 = 0;
        let ok = GetTokenInformation(
            token.0,
            TokenElevation,
            &mut elevation as *mut _ as *mut _,
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        ok != 0 && elevation.TokenIsElevated != 0
    }
}

pub fn enable_backup_privilege() -> Result<(), String> {
    unsafe {
        let mut token: HANDLE = ptr::null_mut();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return Err("İşlem belirteci açılamadı".to_string());
        }
        let token = OwnedHandle(token);

        let mut luid: LUID = zeroed();
        if LookupPrivilegeValueW(ptr::null(), SE_BACKUP_NAME, &mut luid) == 0 {
            return Err("SeBackupPrivilege bulunamadı".to_string());
        }

        let privileges = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };

        if AdjustTokenPrivileges(
            token.0,
            0,
            &privileges,
            size_of::<TOKEN_PRIVILEGES>() as u32,
            ptr::null_mut(),
            ptr::null_mut(),
        ) == 0
        {
            return Err("SeBackupPrivilege atanamadı".to_string());
        }

        if GetLastError() == ERROR_NOT_ALL_ASSIGNED {
            return Err(
                "SeBackupPrivilege atanamadı (yönetici değil veya politika engelliyor)".to_string(),
            );
        }

        Ok(())
    }
}

/// Mevcut exe'yi yönetici yetkisiyle yeniden başlatır.
/// `--elevated` argümanı yeni örneğe eski sürecin WebView2 kilidini
/// bırakması için bekleme yapmasını söyler.
pub fn relaunch_elevated() -> Result<(), String> {
    relaunch_elevated_inner(Some("--elevated".to_string()))
}

pub fn relaunch_elevated_scan(path: &str) -> Result<(), String> {
    if path.contains('"') {
        return Err("Geçersiz yol".to_string());
    }
    relaunch_elevated_inner(Some(format!("--admin-scan \"{}\"", path)))
}

fn relaunch_elevated_inner(extra_params: Option<String>) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Uygulama yolu alınamadı: {}", e))?;
    let exe_wide = to_wide(&exe);
    let params_string = extra_params.unwrap_or_default();
    let parameters: Vec<u16> = params_string
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let verb: Vec<u16> = "runas\0".encode_utf16().collect();

    let mut info: SHELLEXECUTEINFOW = unsafe { zeroed() };
    info.cbSize = size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
    info.lpVerb = verb.as_ptr();
    info.lpFile = exe_wide.as_ptr();
    info.lpParameters = if params_string.is_empty() {
        ptr::null()
    } else {
        parameters.as_ptr()
    };
    info.lpDirectory = ptr::null();
    info.nShow = SW_SHOWNORMAL;

    let launched = unsafe { ShellExecuteExW(&mut info) };
    if launched == 0 {
        let code = unsafe { GetLastError() };
        if code == ERROR_CANCELLED {
            return Err("Yönetici izni verilmedi; işlem başlatılmadı.".to_string());
        }
        return Err(format!("Yönetici olarak başlatılamadı (hata {})", code));
    }

    if !info.hProcess.is_null() {
        unsafe { CloseHandle(info.hProcess) };
    }

    Ok(())
}
