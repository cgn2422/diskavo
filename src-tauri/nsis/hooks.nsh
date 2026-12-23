!macro NSIS_HOOK_PREINSTALL
  ; Diskavo branded installer hints
  !define MUI_FINISHPAGE_RUN "$INSTDIR\${MAINBINARYNAME}.exe"
  !define MUI_FINISHPAGE_RUN_TEXT "Launch Diskavo now"
  !define MUI_FINISHPAGE_LINK "Diskavo - Local disk analyzer, transparent cleaner & quick control panel"
  !define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/cgn2422/diskavo"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Ensure desktop shortcut exists
  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  DetailPrint "Diskavo installed."
  ; Intel PresentMon (MIT) — optional FPS counter. Skipped in silent installs.
  IfSilent deepclean_skip_pm
  MessageBox MB_YESNO|MB_ICONQUESTION "Would you like to enable the FPS counter?$\r$\n$\r$\nIntel PresentMon (Intel, MIT licensed) will be installed silently if you choose Yes.$\r$\nIf you choose No, the HUD will still show CPU/RAM/Disk/GPU, and you can install$\r$\nPresentMon later from Settings." IDNO deepclean_skip_pm
    DetailPrint "Installing Intel PresentMon via winget..."
    ExecWait 'winget install Intel.PresentMon -e --accept-source-agreements --accept-package-agreements --silent'
    ; Add current user to Performance Log Users (SID S-1-5-32-559) via UAC as fallback if PresentMonSharedService is unavailable
    nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command "Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ''-NoProfile'',''-NonInteractive'',''-Command'',''$$sid = New-Object System.Security.Principal.SecurityIdentifier(\\\"S-1-5-32-559\\\"); $$grp = $$sid.Translate([System.Security.Principal.NTAccount]).Value.Split(\\\"\\\\\\\")[-1]; Add-LocalGroupMember -Group $$grp -Member \\\"$$env:USERDOMAIN\\$$env:USERNAME\\\" -ErrorAction SilentlyContinue''"'
    DetailPrint "PresentMon setup finished (if skipped or unavailable, the HUD still works normally)."
  deepclean_skip_pm:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Uninstalling Diskavo. Quarantine and local data can remain in your user folder if desired."
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Clean up context menu entries and autostart registry values
  DeleteRegKey HKCU "Software\Classes\Directory\shell\DeepCleanScan"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\DeepCleanScan"
  DeleteRegKey HKCU "Software\Classes\*\shell\DeepCleanQuarantine"
  DeleteRegKey HKCU "Software\DEEP CLEAN"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Diskavo"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "DEEP CLEAN"
  DetailPrint "Diskavo uninstalled. Context menu entries cleaned up."
!macroend
