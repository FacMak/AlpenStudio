; AlpenMesh Studio - Installer (ohne Administratorrechte, nur fuer den aktuellen Benutzer)
Unicode true
!include "MUI2.nsh"
!define APP "AlpenMesh Studio"
!ifndef VER
  !define VER "1.0.1"
!endif
!define EXE "AlpenMeshStudio.exe"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlpenMeshStudio"
Name "${APP}"
OutFile "AlpenMesh_Studio_Setup_${VER}.exe"
InstallDir "$LOCALAPPDATA\Programs\AlpenMesh Studio"
InstallDirRegKey HKCU "Software\AlpenMeshStudio" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "AlpenMesh Studio jetzt starten"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"
VIProductVersion "${VER}.0"
VIAddVersionKey /LANG=${LANG_GERMAN} "ProductName" "${APP}"
VIAddVersionKey /LANG=${LANG_GERMAN} "FileDescription" "${APP} Setup"
VIAddVersionKey /LANG=${LANG_GERMAN} "FileVersion" "${VER}"
VIAddVersionKey /LANG=${LANG_GERMAN} "CompanyName" "AlpenMesh"
VIAddVersionKey /LANG=${LANG_GERMAN} "LegalCopyright" "AlpenMesh"

Section "Install"
  nsExec::Exec 'taskkill /IM ${EXE} /F'
  Sleep 500
  SetOutPath "$INSTDIR"
  File "${EXE}"
  File "icon.ico"
  WriteUninstaller "$INSTDIR\Deinstallieren.exe"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  CreateShortcut "$DESKTOP\${APP}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  WriteRegStr HKCU "Software\AlpenMeshStudio" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "AlpenMesh"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Deinstallieren.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" 7200
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM ${EXE} /F'
  Sleep 500
  Delete "$INSTDIR\${EXE}"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Deinstallieren.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"
  RMDir /r "$APPDATA\AlpenMeshStudio"
  DeleteRegKey HKCU "${UNKEY}"
  DeleteRegKey HKCU "Software\AlpenMeshStudio"
SectionEnd
