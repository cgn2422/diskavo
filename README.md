# Diskavo

[![CI](https://github.com/Cagan2112/diskavo/actions/workflows/ci.yml/badge.svg)](https://github.com/Cagan2112/diskavo/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20(x64)-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Offline](https://img.shields.io/badge/privacy-100%25%20offline%20%E2%80%A2%20zero%20telemetry-brightgreen)

**Diskavo** is a **100% local**, **offline-first**, and **safety-focused** Windows 10/11 desktop utility built with **Rust + Tauri 2 + React**. It combines disk analysis, transparent cleanup, smart file organization, offline file conversion, an encrypted password vault, and a game-friendly quick control panel in a single lightweight (~5 MB) app.

> **Core design principle:** *"Analyze first, show the exact affected files, explain the risk, ask for approval, then act."*
> Diskavo never silently deletes files in one click and contains zero fake optimizations (no registry cleaners, RAM boosters, or random service killers).

<p align="center">
  <img src="./assets/screenshots/overview.png" alt="Diskavo Overview" width="820" />
</p>

---

## Why Diskavo?

| Feature | **Diskavo** | CCleaner | BleachBit | WizTree |
|---|---|---|---|---|
| **Installer Size** | **~5.2 MB** (Rust + Tauri) | ~60+ MB | ~15 MB | ~5 MB |
| **100% Offline & Zero Telemetry** | Yes *(opt-in Speed Test only)* | No | Yes | Yes |
| **Open Source (MIT)** | **Yes** | No | Yes (GPL) | No |
| **SHA-256 Quarantine & One-Click Undo** | **Yes** | No | No | No |
| **No Fake Registry / RAM Boosters** | **Yes** | No | Yes | Yes |
| **Offline File Converter + Radial Picker** | **Yes** | No | No | No |
| **Alt+Q Panel, WASAPI Mixer & Game HUD** | **Yes** | No | No | No |
| **Encrypted Local Vault & Clipboard History** | **Yes** | No | No | No |

---

## Download & Installation

### Prebuilt Windows Installer (Recommended)
Download `Diskavo_1.0.0_x64-setup.exe` (with `SHA256SUMS.txt` checksum verification) from the **[Latest Release](https://github.com/Cagan2112/diskavo/releases/latest)** page and run it.

> [!NOTE]
> **Windows SmartScreen:** Because Diskavo is an independent open-source project without a paid code-signing certificate yet, Windows SmartScreen may show *"Windows protected your PC"* on first run. Click **More info → Run anyway** to install, or verify and build directly from source below.

### Build from Source
Requirements: **Node.js 18+**, **Rust & Cargo 1.80+**, **Visual Studio Build Tools (Desktop development with C++)**.

```powershell
# 1. Install frontend dependencies
npm install

# 2. Run in development mode
npx tauri dev

# 3. Build release binary and NSIS / MSI installers
npx tauri build
```

---

## Features

### 1. Disk Analysis & Storage Insights
- **User-Controlled & Admin Scanning:** Scans only the drive or folder you pick using multi-threaded traversal, with optional Administrator (elevated) scan support for restricted system folders.
- **Hierarchical Breakdown & Large Files:** Displays total/used/free space charts, largest folders, and largest files with instant filtering by extension, category (Video, Audio, Archive, Document, Image, Code, etc.), size, and last-modified date.
- **Fault-Tolerant & Loop-Safe:** Handles `Access Denied`, locked files, and long paths without crashing; prevents symlink/junction loops and cross-volume traversal.
- **3-Stage Streaming Duplicate Finder:**
  1. Size grouping to eliminate unique sizes immediately,
  2. First-4 KB SHA-256 pre-hash filter,
  3. 64 KB streaming full SHA-256 only for matching candidates — multi-GB files are never loaded into RAM.
  - Matches by content regardless of filename and never auto-deletes (*Keep Newest*, *Keep Oldest*, or manual selection).
- **Empty Folders, Growth Analysis & Time Machine:** Finds empty folder trees, tracks folder growth across past scans, and compares historical storage snapshots.

<p align="center">
  <img src="./assets/screenshots/disk-analysis.png" alt="Diskavo Disk Analysis" width="820" />
</p>

### 2. Transparent, Risk-Tiered Cleanup & Maintenance
- **Low Risk (Safe):** User Temp files older than 24 hours (`%TEMP%`), app crash dumps (`.dmp`), DirectX shader cache, and Windows thumbnail cache.
- **Medium Risk (Cache, opt-in):** Chrome, Edge, Brave, and Opera Web/Code/GPU caches, NPM cache, Discord cache/GPU cache, Microsoft Teams cache, and Spotify cache — clearly explains impact and is unchecked by default.
- **High Risk (Separate Explicit Approval):** Files older than 30 days in `Downloads`; requires an extra confirmation checkbox before running.
- **Engine-Level Protection:** `C:\Windows` (`System32`, `WinSxS`, `Installer`), `Program Files`, `ProgramData`, `$Recycle.Bin`, registry hives, credential stores, and other users' profiles are hard-blocked using canonical path checks (immune to 8.3 short-path bypasses).
- **Storage Detective (Local Assistant) & Health Check:** Fully offline natural-language storage assistant with typo tolerance (missing/extra/swapped letters, adjacent-key typos, compound queries) that answers storage questions directly from your scan data.
- **Smart File Organizer:** 100% local (no cloud or AI model downloads) file classifier for Documents, Invoices, Contracts, Images, etc. Leaves existing subfolders untouched, shows a full preview plan before moving anything via `fs::rename`, avoids filename collisions, and logs every move to `organizer_history.json` for **one-click undo**.
- **Startup Programs Manager:** Scans Registry `Run`/`RunOnce` (HKCU, HKLM, WOW6432Node) and Startup folders, backs up disabled items for one-click restore, and protects Windows security components and Diskavo itself.
- **App Uninstaller & Leftover Finder:** Lists installed applications and scans for leftover folders/entries after uninstalling.

<p align="center">
  <img src="./assets/screenshots/cleanup.png" alt="Diskavo Transparent Risk-Tiered Cleanup" width="820" />
</p>

### 3. Quarantine, Undo & Reporting
- **Quarantine Instead of Direct Delete:** Moves selected files to `%LOCALAPPDATA%\DiskavoData\Quarantine\` with atomic unique filenames so identically named files never overwrite each other.
- **Integrity & Race-Condition Protection:** Verifies cross-drive copies and restores with SHA-256; checks file size and modification time before moving and aborts if the file changed since the scan.
- **Collision-Safe Restore & Double-Confirmed Permanent Delete:** Never overwrites existing files on restore; permanent deletion requires an explicit second confirmation.
- **Local History & Reports:** Stores scan and audit history in a local SQLite database; exports to Excel-compatible **CSV** (UTF-8 BOM), structured **JSON**, and **PDF**.

### 4. Offline File Converter & Radial Quick Picker
- **Fast Local Converter:** Converts files completely offline with zero external tools or cloud uploads:
  - `PDF` → `TXT`, `DOCX`, `MD`, `HTML`
  - `DOCX` → `TXT`, `MD`, `HTML`, `PDF`
  - `TXT`, `MD`, `HTML`, `CSV`, `JSON` ↔ `TXT`, `MD`, `HTML`, `DOCX`, `PDF`
  - `CSV` ↔ `JSON` ↔ `XLSX` (Excel) & Markdown tables
  - `PNG`, `JPG`, `WEBP`, `BMP`, `GIF` ↔ each other and `PDF`
- **Explorer & Desktop Radial Quick Picker:** **Left-click and hold (~450 ms, without dragging)** on a single convertible file in **Windows File Explorer** or on the **Windows Desktop** to open a circular format picker right at your cursor and convert the file directly into your Downloads folder. Only triggers in File Explorer and on the Desktop — never interrupts games or other apps.

<p align="center">
  <img src="./assets/screenshots/radial-demo.gif" alt="Diskavo Radial Quick Converter Demo" width="320" />
</p>

### 5. Encrypted Password Vault & Clipboard History
- **Encrypted Local Vault:** Stores credentials in `vault.dat` encrypted with **Argon2id + AES-256-GCM**. Supports either a user-chosen master password or a random key stored in **Windows Credential Manager**; decrypted entries remain in memory only while the vault is unlocked.
- **Clipboard History:** Captures text, file path lists, and images. Text and file lists are retained for your chosen retention period; images are kept in memory for the current session only.

### 6. Alt+Q Quick Overlay Panel, System Center, Audio Mixer & HUD
- **Quick Overlay Panel (`Alt+Q`):** Configurable hotkey (`Alt+Q`, `Alt+W`, `Alt+Z`, `Ctrl+Shift+Space`), side (left/right), and width. Uses a low-level keyboard hook so it works over fullscreen games, opening without stealing focus when a fullscreen app is active and restoring focus on close.
- **Command Palette:** Fuzzy English/Turkish search, `> = ? # @` command modes, instant calculator / unit / date converter, and app/file/window/clipboard search with native Windows icons.
- **System Center & Game Mode:** Diagnoses what is slowing down your PC, shows per-app CPU/RAM usage, lets you gracefully close, lower priority, or terminate non-system processes. **Game Mode** lowers priority of heavy background apps without closing anything or touching the foreground app or audio-playing apps, persisting original priorities to disk for crash-safe recovery.
- **Per-App Audio Mixer (WASAPI) & Media Controls:** Individual volume sliders, mute toggles, live audio levels, and media playback controls.
- **Game-Friendly HUD:** Always-on-top translucent overlay displaying CPU, RAM, Disk, GPU, and optional FPS (via Intel PresentMon), with configurable corner position and opacity.
- **Internet Speed Test:** Real-time gauge powered by `speed.cloudflare.com` (10 ping samples, parallel download/upload workers, gaming / 4K / video-call suitability ratings, and local history). *This is the only feature that connects to the internet, and only when you start a test.*
- **Windows Explorer Integration, Themes & Languages:** Optional per-user (`HKCU`) right-click menu entries (*Analyze with Diskavo*, *Quarantine with Diskavo*, *Convert with Diskavo*, *Quick Convert*), **English (default)** and **Turkish** UI, plus Light, Dark, and System themes.

<p align="center">
  <img src="./assets/screenshots/overlay-demo.gif" alt="Diskavo Alt+Q Quick Overlay Panel Demo" width="350" />
</p>

---

## Tech Stack

| Layer | Technology | Notes |
|---|---|---|
| **Desktop Runtime** | Tauri 2 + WebView2 | Small installer (~5 MB), low RAM footprint, native Windows API integration |
| **Core Engine** | Rust | Memory safety, multi-threaded scanning, streaming SHA-256, Argon2id + AES-256-GCM |
| **Frontend** | React 18 + TypeScript + Vite | Fast, type-safe reactive UI |
| **Styling** | Tailwind CSS + Lucide Icons + IBM Plex Sans / JetBrains Mono | Semantic design tokens for Light & Dark themes |
| **Database** | SQLite 3 (`rusqlite` bundled) | 100% local scan, quarantine, and audit history |

---

## Privacy & Security

1. **Offline by Default:** File names, paths, and contents are never sent to any external server. The sole optional network feature is the Speed Test page when explicitly triggered by the user.
2. **Zero Telemetry & No Accounts:** No analytics, crash trackers, ads, subscriptions, or sign-in requirements.
3. **Transparent Security Model:** See [SECURITY.md](./SECURITY.md) for full details on protected paths, quarantine verification, and safety guarantees.

---

## License

Licensed under the [MIT License](./LICENSE).
