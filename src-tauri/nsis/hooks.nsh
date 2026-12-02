!macro NSIS_HOOK_PREINSTALL
  ; Diskavo branded installer hints
  !define MUI_FINISHPAGE_RUN "$INSTDIR\${MAINBINARYNAME}.exe"
  !define MUI_FINISHPAGE_RUN_TEXT "Diskavo'yu şimdi başlat"
  !define MUI_FINISHPAGE_LINK "Diskavo - Disk analizi, güvenli temizlik ve hızlı kontrol paneli"
  !define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Masaüstü kısayolunu garanti altına al
  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  DetailPrint "Diskavo kuruldu."
  ; Intel PresentMon (MIT) — FPS gostergesi icin. Sessiz kurulumda soru sorulmaz.
  IfSilent deepclean_skip_pm
  MessageBox MB_YESNO|MB_ICONQUESTION "FPS sayacini kullanmak ister misiniz?$\r$\n$\r$\nIntel PresentMon (Intel, MIT lisansli) kurulumu sececeginizde sessizce kurulur.$\r$\nHayir derseniz HUD CPU/RAM/Disk/GPU gostermeye devam eder; isterseniz sonra$\r$\nAyarlar'dan kurabilirsiniz." IDNO deepclean_skip_pm
    DetailPrint "Intel PresentMon kurulumu secildi, winget ile kuruluyor..."
    ExecWait 'winget install Intel.PresentMon -e --accept-source-agreements --accept-package-agreements --silent'
    ; Windows 11'de PresentMon ETW erisimi icin kullaniciyi Performance Log Users (S-1-5-32-559) grubuna ekle
    nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -WindowStyle Hidden -Command "$$sid = New-Object System.Security.Principal.SecurityIdentifier(\"S-1-5-32-559\"); $$grp = $$sid.Translate([System.Security.Principal.NTAccount]).Value.Split(\"\\\")[-1]; Add-LocalGroupMember -Group $$grp -Member \"$$env:USERDOMAIN\\$$env:USERNAME\" -ErrorAction SilentlyContinue"'
    DetailPrint "PresentMon kurulumu tamamlandi (basarisiz olursa HUD yine butun ozellikleriyle calisir)."
  deepclean_skip_pm:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Diskavo kaldırılıyor. Karantina ve yerel veriler (isterseniz) kullanıcı dizininde kalabilir."
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Sağ tık menü kayıtlarını ve işaret anahtarını temizle
  DeleteRegKey HKCU "Software\Classes\Directory\shell\DeepCleanScan"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\DeepCleanScan"
  DeleteRegKey HKCU "Software\Classes\*\shell\DeepCleanQuarantine"
  DeleteRegKey HKCU "Software\DEEP CLEAN"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Diskavo"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "DEEP CLEAN"
  DetailPrint "Diskavo kaldırıldı. Sağ tık menü kayıtları temizlendi."
!macroend
