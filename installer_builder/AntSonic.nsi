; AntSonic 3D — Official Nullsoft Scriptable Install System (NSIS MUI2) Installer
; Producer: AntForge Technology

Unicode True
!include "MUI2.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "4.0.0"
!endif
!ifndef STAGE_DIR
  !error "STAGE_DIR must be defined via /DSTAGE_DIR=..."
!endif
!ifndef OUT_FILE
  !define OUT_FILE "AntSonic_Installer.exe"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "antsonic.ico"
!endif

Name "AntSonic 3D v${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\AntForge Technology\AntSonic"
InstallDirRegKey HKCU "Software\AntForge Technology\AntSonic" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUnInstDetails show

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "AntSonic 3D"
VIAddVersionKey "CompanyName" "AntForge Technology"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2027 AntForge Technology"
VIAddVersionKey "FileDescription" "AntSonic 3D 7.1.2 / 5.1.2 Spatial Studio Installer"
VIAddVersionKey "FileVersion" "${APP_VERSION}.0"
VIAddVersionKey "ProductVersion" "${APP_VERSION}.0"

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\MyAtmos3D.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Uruchom AntSonic 3D teraz"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Polish"
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "German"

Function .onInit
  !insertmacro MUI_LANGDLL_DISPLAY
FunctionEnd

Section "AntSonic 3D (Rdzeń + Silnik 7.1.2 / 5.1.2)" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"

  DetailPrint "Kopiowanie plików AntSonic 3D..."
  File /r "${STAGE_DIR}\*.*"

  DetailPrint "Konfigurowanie środowiska Python (offline)..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\setup_env.ps1" -InstallDir "$INSTDIR"'

  DetailPrint "Tworzenie skrótów na Pulpicie i w Menu Start..."
  CreateDirectory "$SMPROGRAMS\AntSonic 3D"
  CreateShortcut "$SMPROGRAMS\AntSonic 3D\AntSonic 3D.lnk" "$INSTDIR\MyAtmos3D.exe" "" "$INSTDIR\antsonic.ico" 0
  CreateShortcut "$SMPROGRAMS\AntSonic 3D\Odinstaluj AntSonic 3D.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\AntSonic 3D.lnk" "$INSTDIR\MyAtmos3D.exe" "" "$INSTDIR\antsonic.ico" 0

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Register in Windows Apps & Features (HKCU - no admin required)
  WriteRegStr HKCU "Software\AntForge Technology\AntSonic" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\AntForge Technology\AntSonic" "Version" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "DisplayName" "AntSonic 3D (AntForge Technology)"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "Publisher" "AntForge Technology"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "DisplayIcon" "$INSTDIR\antsonic.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\AntSonic 3D.lnk"
  RMDir /r "$SMPROGRAMS\AntSonic 3D"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AntSonic3D"
  DeleteRegKey HKCU "Software\AntForge Technology\AntSonic"
  RMDir /r "$INSTDIR"
SectionEnd
