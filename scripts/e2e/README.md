# End-to-End Tests

Runs the release application inside an isolated sandbox and verifies real Tauri commands and UI interactions via WebView2 DevTools (CDP). Real user data is never touched: `LOCALAPPDATA`, `APPDATA`, `TEMP`, and the WebView2 profile are redirected under `scripts/e2e/sandbox/`.

```powershell
npx tauri build --no-bundle
node scripts/e2e/functional.mjs   # 61 checks: scan, cancel, duplicates, quarantine, cleanup, reports, startup
node scripts/e2e/ui.mjs           # 33 checks: page flows + light/dark screenshots (scripts/e2e/shots/)
```

Pass the `DC_EXE` environment variable to target a different executable.

Notes:
- `USERPROFILE` is not redirected (WebView2 fails to launch if it changes). Therefore, the real `Downloads` folder is read-only; the `old_downloads` cleanup candidate is never cleaned during tests.
- The startup test adds a harmless `DeepCleanE2E` value under `HKCU\…\Run` and removes it on exit (even on failure); `REGISTRY_CLEAN true` in the output verifies cleanup.
- Run `functional.mjs` first; `ui.mjs` reuses the sandbox it creates.

## Clean Install + Media (`fresh.mjs`)

Simulates a fresh launch with empty AppData: visits every page, toggles the HUD (verifies no hang), opens the `Alt+Q` overlay, and tests a live media session. A track should be playing for the media check; the test pauses/resumes and temporarily adjusts volume before restoring it.

```powershell
node scripts/e2e/fresh.mjs
```

## Per-Page Interactive Checks (`pages.mjs`)

Exercises every button, filter, search box, and confirmation modal on the Duplicates, Empty Folders, Large Files, and Quarantine pages against sandbox data (87 checks, including Empty Folders deletion). *"Show"* / *"Open in Explorer"* buttons open real Explorer windows (closed on exit); *"Open file"* opens and closes Notepad. The native folder picker (*Browse*) is not automated.

```powershell
node scripts/e2e/pages.mjs
```

## Smart Organizer (`organizer.mjs`)

Tests the full Plan → Select → Confirm → Apply → Undo → *"What is this folder for?"* flow in the real UI against sandbox data (41 checks): classification (name, extension, content hints), year grouping, skipped files (partial downloads, shortcuts, recent files, subfolders), cancellation, moving, undo, and empty-folder cleanup.

## Command Palette Unit Tests (`palette-unit.mjs`)

Headless (no UI window); directly tests calculator, fuzzy matching, and palette engine logic (144 checks). Safe to run while gaming or working.

## Command Palette UI Test (`overlay-palette.mjs`)

Opens the real `Alt+Q` overlay panel: **visible on screen, takes focus, and stays always-on-top.** Do not run while typing or playing fullscreen games.

## System Center + Game Mode + Mixer (`sysmix.mjs`)

19 checks: process groups, protected-process rejection, Game Mode round-trip (lowers and restores priority of a spawned load process, writes/removes state file), 1-step mixer volume change and restore, and System/Mixer overlay tabs. Briefly opens the overlay (takes focus); do not run while gaming.

## Native Icons (`icons.mjs`)

Searches for `"hesap"`, `"steam"`, `"chrome"`, and `"belgeler"` in the `Alt+Q` palette and captures screenshots of native Windows icons for apps, files, and folders (`shots/icons-*.png`). Briefly opens the overlay; do not run while gaming.

## Speed Test (`speedtest.mjs`)

Clicks Start on the Speed Test page and captures live gauge/chart screenshots across ping, download, and upload phases (`shots/speed-*.png`). **Generates real network traffic** (~60 MB download + ~20 MB upload, ~35s).

## Storage Detective Unit Tests (`detective-unit.mjs`)

Locally tests typo-tolerant, concatenated/missing-letter, English, Turkish, and compound queries in the Storage Detective (126 checks). Headless (no app window).

```powershell
node scripts/e2e/detective-unit.mjs
```

## Quick Converter Radial Picker (`radial.mjs`)

Launches the radial picker via `--radial <file>`, hovers a slice, and saves a screenshot (`shots/radial-*.png`).
