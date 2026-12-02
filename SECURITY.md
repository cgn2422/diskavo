# Diskavo — Security Design and Risk Classification

This document describes the architectural security principles, risk tiers, operating system integrity protections, and data privacy standards of **Diskavo**.

---

## 1. Core Security Principles

1. **Read-Only by Default:** During scanning and analysis, no file is modified, moved, or deleted.
2. **Never Act Without User Approval:** Even moving a single file to quarantine or deleting it requires explicit user confirmation.
3. **Quarantine First:** Instead of immediate irreversible deletion, files are moved to the local quarantine vault first.
4. **Zero Telemetry & Local Isolation:** Diskavo never transmits file names, paths, contents, or system information to any remote server. The sole optional network feature is the opt-in Speed Test page (which exchanges meaningless test payloads with Cloudflare only when you press Start).

---

## 2. Risk Classification

| Risk Level | Definition | Example Locations / Targets | Default State |
|---|---|---|---|
| **Low Risk** | Verified safe old temporary files | `%TEMP%` (older than 24h), App Crash Dumps (`.dmp`), DirectX Shader Cache, Windows Thumbnail Cache | Selected |
| **Medium Risk** | Application and web browser caches | Chrome/Edge/Brave/Opera caches, NPM, Discord, Teams, Spotify caches | Unselected (user opts in; explicit impact notice shown) |
| **High Risk** | Older user files that may contain personal data | `Downloads` (files older than 30 days) | Unselected (requires an extra confirmation checkbox in the modal) |
| **Critical / Blocked** | Operating system and program execution integrity | `C:\Windows`, `System32`, `WinSxS`, `Program Files`, `bootmgr` | **HARD BLOCKED** (never suggested, never deletable) |

---

## 3. System Protection Mechanisms

### 3.1. Critical Path Filter (`FilesystemSafety::is_critical_system_path`)
The core safety module automatically locks the following locations:
- **Drive-root system folders** (on every drive): `Windows`, `Program Files`, `Program Files (x86)`, `ProgramData`, `Recovery`, `System Volume Information`, `$Recycle.Bin`, `$Windows.~BT`, `$Windows.~WS`, `$WinREAgent`, `Boot`, `EFI`
- At any depth: `System32`, `SysWOW64`, `WinSxS`
- Drive root paths (`C:\`, `D:\`, `\\?\C:\`)
- Core kernel and boot files: `pagefile.sys`, `swapfile.sys`, `hiberfil.sys`, `bootmgr`, `bootnxt`
- Registry hives: `NTUSER.DAT*`, `UsrClass.dat*`
- Sensitive per-user Windows stores: `Microsoft\Protect`, `Crypto`, `Credentials`, `Vault`, `SystemCertificates`
- **Other users' profiles** (`C:\Users\<other>`). Only the signed-in user's profile and `C:\Users\Public` may be acted on — even when running as Administrator.
- Diskavo's own data directory (`%LOCALAPPDATA%\DiskavoData`: database, quarantine, backups)

Checks run on path components against both the supplied path and its **canonical** path. This prevents 8.3 short names (`C:\PROGRA~1`), relative paths, and `..` traversal tricks from bypassing protection. Root-anchored matching ensures user folders like `D:\Projects\boot` are not falsely blocked.

Any quarantine or delete request targeting these paths is immediately rejected at the core engine level (`SECURITY BLOCK`).

### 3.2. Symlink and Junction Loop Protection
Windows junctions (reparse points) and directory symbolic links:
- Are detected by the scanner (`FILE_ATTRIBUTE_REPARSE_POINT`).
- Are never entered during recursive traversal, preventing infinite loops and unintended jumps to critical paths outside the chosen scope.

### 3.3. Race-Condition Verification
Milliseconds before quarantining or deleting a file, `FilesystemSafety::verify_file_for_action` verifies:
1. The file still physically exists.
2. Its current size matches the size observed during the scan.
3. Its modification timestamp matches the timestamp observed during the scan.
4. It is not a symbolic link or reparse point.

If another program or user modified the file after scanning, the operation is aborted for safety.

The UI sends the scan-time size and modification time (`QuarantineRequest`) with every quarantine request. For cleanup candidates, the backend re-collects matching files at confirmation time using the same age/depth rules; folders themselves are never moved.

### 3.4. Quarantine Integrity & Collision Protection
- The SHA-256 hash of every quarantined file is computed and stored in the local SQLite database.
- Quarantine destination filenames are **atomically reserved** via `create_new` (timestamp + sequence counter). Even two identically named files moved in the same millisecond cannot overwrite each other.
- Cross-drive moves verify the destination copy with SHA-256 before removing the source.
- If the database write fails, the file move is rolled back so no untracked files remain in quarantine.
- On restore, the quarantined file's hash is compared against the database record; any mismatch aborts the restore (`INTEGRITY ERROR`).
- The original restore path is also atomically reserved. If a file with the same name already exists there, it is **never overwritten** and a conflict error is reported.
- Permanent deletion only applies to records in the `Quarantined` state.
- Quarantine **does not free disk space**; it only relocates files. Space is reclaimed only after permanent deletion from Quarantine, and the UI states this clearly.

### 3.5. Shell & WebView Hardening
- The `open_file` command refuses executable and script types (`.exe`, `.msi`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.js`, `.lnk`, `.reg`, etc.). Clicking an item in a file list cannot execute code; such files can only be revealed in File Explorer.
- Production builds enforce a strict Content Security Policy (CSP): only the app's bundled scripts/styles and the Tauri IPC channel are permitted; external resources cannot be loaded.

---

## 4. Rejection of Fake Optimization Features

Diskavo intentionally **omits** the following harmful or misleading features:
- **Registry Cleaners:** Per Microsoft's official guidance, blindly cleaning the registry does not improve performance and frequently breaks system components.
- **RAM Cleaners / Boosters:** Forcing memory pages out to the pagefile shows fake "free RAM" for a moment and then slows the system down as data is paged back in from disk.
- **Background Service Killers:** Disabling arbitrary Windows services leads to security regressions and update failures.
