# Diskavo — Windows 10/11 Installation & Getting Started Guide

This guide covers installing, running, and building **Diskavo** on Windows 10 and Windows 11 (64-bit).

---

> [!WARNING]
> ### Windows 10 Security Note (End of Support)
> Microsoft has ended standard public support for Windows 10 Home and Pro.
> While Diskavo is natively optimized to run smoothly on Windows 10, to protect your system:
> - Keep your OS updated with the latest available security patches.
> - Only download executable installers (`.exe`) from trusted sources (such as the official GitHub Releases page).
> - Because Diskavo is offline-first, none of your file names, paths, or contents are ever transmitted to external servers.

---

## System Requirements

- **OS:** Windows 10 (Version 2004, Build 19041 or newer) or Windows 11 (64-bit).
- **CPU:** x86_64 (Intel / AMD 64-bit).
- **Memory (RAM):** At least 512 MB available RAM.
- **Disk Space:** ~20 MB free space for the app.
- **WebView2 Runtime:** Included with Microsoft Edge on Windows 10/11 (`Evergreen WebView2 Runtime`).

---

## Installation & Running

### Option 1: Prebuilt Installer (Recommended)
1. Download `Diskavo_1.0.0_x64-setup.exe` from the **[GitHub Releases](https://github.com/Cagan2112/diskavo/releases/latest)** page.
2. Run the installer and follow the on-screen steps.
3. Launch **Diskavo** from the Start Menu or desktop shortcut.

### Option 2: Portable Binary
Diskavo can also run as a standalone portable executable:
1. Copy `src-tauri/target/release/diskavo.exe` to any folder (e.g., Desktop or `C:\Program Files\Diskavo`).
2. Double-click `diskavo.exe` to start immediately with no wizard or internet connection required.

---

### Option 3: Build from Source

#### Prerequisites
1. **Node.js:** https://nodejs.org (v18 or newer)
2. **Rust & Cargo:** https://rust-lang.org (1.80 or newer)
3. **C++ Build Tools:** Visual Studio Build Tools (*Desktop development with C++* workload)

#### Step-by-Step Commands

1. **Enter the project directory:**
   ```powershell
   cd diskavo
   ```

2. **Install frontend dependencies:**
   ```powershell
   npm install
   ```

3. **Build the frontend:**
   ```powershell
   npm run build
   ```

4. **Run Rust tests:**
   ```powershell
   cd src-tauri
   cargo test
   cd ..
   ```

5. **Build the release binary and installer:**
   ```powershell
   npx tauri build
   ```
   The optimized binary is created at `src-tauri\target\release\diskavo.exe`, and installers are placed in `src-tauri\target\release\bundle\`.

---

## First-Time Usage

1. **Overview:**
   - Displays all connected local and removable drives with usage meters.
   - Click *"Analyze This Drive"* on any drive to start immediately.

2. **Disk Analysis:**
   - Click *"Browse"* to pick a specific folder (such as `Downloads` or `Videos`), or scan an entire drive.
   - Click *"Start Scan"* to view the folder hierarchy and largest files.

3. **Duplicate Finder:**
   - Open *"Duplicates"*, choose a folder and minimum file size (e.g., `> 1 MB`).
   - Review exact SHA-256 content matches and use *"Keep Newest"* or *"Keep Oldest"* to move duplicates to Quarantine.

4. **Quarantine & Undo:**
   - Review all quarantined files at any time under *"Quarantine & Undo"* and restore them to their original locations in one click.
