; Windows installer: finds OBS, reads its version, and installs into the plugin folder that version loads.
;   makensis /DVERSION=<version> /DPAYLOAD=<folder with studiohost.dll and data> /DOUTPUT=<file.exe> installer.nsi
; Silent install: <file.exe> /S [/NOUPDATES] [/D=<OBS folder>]
;
;                  plugin                                               data
; OBS 33 and newer ProgramData\obs-studio\plugins\studiohost            ...\studiohost\data
; OBS 31 and 32    ProgramData\obs-studio\plugins\studiohost\bin\64bit  ...\studiohost\data
; portable, 33+    <OBS>\plugins\studiohost                             ...\studiohost\data
; portable, 31-32  <OBS>\obs-plugins\64bit                              <OBS>\data\obs-plugins\studiohost

Unicode true
SetCompressor /SOLID lzma

!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include Sections.nsh

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Studio Host"
!define OBS_EXE "bin\64bit\obs64.exe"

Name "Studio Host"
OutFile "${OUTPUT}"
RequestExecutionLevel admin
ManifestDPIAware true
BrandingText "Studio Host ${VERSION}"
ShowInstDetails show
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "Studio Host"
VIAddVersionKey CompanyName "Callstrom Code Works"
VIAddVersionKey FileDescription "Studio Host installer"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "GPL-2.0-or-later"

Var Major      ; OBS's major version
Var ObsVersion ; the whole version, for messages
Var Portable   ; 1 when OBS runs in portable mode, where it ignores ProgramData
Var ModuleDir  ; where studiohost.dll goes
Var DataDir    ; where the data goes
Var ChoiceRead ; 1 once the last choice about updates was read

!define MUI_ABORTWARNING
!define MUI_PAGE_HEADER_TEXT "Choose your OBS"
!define MUI_PAGE_HEADER_SUBTEXT "Choose the OBS Studio to add Studio Host to."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Studio Host will be added to the OBS Studio in this folder. Setup checks which version it is and installs to the plugin folder that version uses.$\r$\n$\r$\nClose OBS before you continue."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "OBS Studio folder"
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckObs
!insertmacro MUI_PAGE_DIRECTORY
!define MUI_COMPONENTSPAGE_SMALLDESC
!define MUI_COMPONENTSPAGE_TEXT_TOP "Choose whether Studio Host looks for updates. You can change this later in the Setup tab of the Studio Host dock."
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; A loaded plugin can't be opened for writing, which shows that OBS is still running.
!macro StopIfInUse file
  !define InUseId ${__COUNTER__}
  ${If} ${FileExists} "${file}"
    try_${InUseId}:
    ClearErrors
    FileOpen $0 "${file}" a
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "OBS is still using Studio Host. Close OBS, then choose Retry.$\r$\n$\r$\n${file}" /SD IDCANCEL IDRETRY try_${InUseId}
      SetErrorLevel 3
      Quit
    ${EndIf}
    FileClose $0
  ${EndIf}
  !undef InUseId
!macroend

; The copies inside an OBS folder: from the older zip packages, and in portable mode.
!macro RemoveFromObsFolder obs
  Delete "${obs}\obs-plugins\64bit\studiohost.dll"
  Delete "${obs}\obs-plugins\64bit\studiohost.pdb"
  RMDir /r "${obs}\data\obs-plugins\studiohost"
!macroend

Function .onInit
  SetShellVarContext all ; makes $APPDATA the ProgramData folder
  ${If} $INSTDIR == "" ; not given with /D=
    SetRegView 64
    ReadRegStr $INSTDIR HKLM "Software\OBS Studio" ""
    ${If} $INSTDIR == ""
      SetRegView 32
      ReadRegStr $INSTDIR HKLM "Software\OBS Studio" ""
      SetRegView 64
    ${EndIf}
    ${If} $INSTDIR == "" ; OBS from Steam
      ReadRegStr $INSTDIR HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Steam App 1905180" "InstallLocation"
    ${EndIf}
    ${If} $INSTDIR == ""
      StrCpy $INSTDIR "$PROGRAMFILES64\obs-studio"
    ${EndIf}
  ${EndIf}
  SetRegView 64
FunctionEnd

; Sets the variables above from the OBS in $INSTDIR, or explains what is wrong and aborts.
Function CheckObs
  ${IfNot} ${FileExists} "$INSTDIR\${OBS_EXE}"
    MessageBox MB_OK|MB_ICONEXCLAMATION "OBS Studio isn't in this folder:$\r$\n$INSTDIR$\r$\n$\r$\nChoose the folder that contains OBS's bin and data folders. If OBS isn't installed yet, install it first." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}

  ClearErrors
  GetDLLVersion "$INSTDIR\${OBS_EXE}" $0 $1
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Setup couldn't read the version of OBS in:$\r$\n$INSTDIR" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  IntOp $Major $0 >> 16
  IntOp $Major $Major & 0xFFFF
  IntOp $2 $0 & 0xFFFF
  IntOp $3 $1 >> 16
  IntOp $3 $3 & 0xFFFF
  StrCpy $ObsVersion "$Major.$2.$3"
  ${If} $Major < 31
    MessageBox MB_OK|MB_ICONEXCLAMATION "Studio Host needs OBS Studio 31 or newer. This is $ObsVersion. Update OBS, then run this again." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}

  ; The same files that OBS looks for.
  StrCpy $Portable 0
  ${If} ${FileExists} "$INSTDIR\portable_mode"
  ${OrIf} ${FileExists} "$INSTDIR\portable_mode.txt"
  ${OrIf} ${FileExists} "$INSTDIR\obs_portable_mode"
  ${OrIf} ${FileExists} "$INSTDIR\obs_portable_mode.txt"
    StrCpy $Portable 1
  ${EndIf}

  ${If} $Portable == 1
  ${AndIf} $Major < 33
    StrCpy $ModuleDir "$INSTDIR\obs-plugins\64bit"
    StrCpy $DataDir "$INSTDIR\data\obs-plugins\studiohost"
  ${Else}
    ${If} $Portable == 1
      StrCpy $ModuleDir "$INSTDIR\plugins\studiohost"
    ${Else}
      StrCpy $ModuleDir "$APPDATA\obs-studio\plugins\studiohost"
    ${EndIf}
    StrCpy $DataDir "$ModuleDir\data"
    ${If} $Major < 33
      StrCpy $ModuleDir "$ModuleDir\bin\64bit"
    ${EndIf}
  ${EndIf}

  Call ReadUpdatesChoice
FunctionEnd

Section "Studio Host" SecMain
  SectionIn RO
  ${If} ${Silent} ; the page that runs this isn't shown
    Call CheckObs
  ${EndIf}

  !insertmacro StopIfInUse "$INSTDIR\obs-plugins\64bit\studiohost.dll"
  ${If} $Portable == 1
    !insertmacro StopIfInUse "$INSTDIR\plugins\studiohost\studiohost.dll"
  ${Else}
    !insertmacro StopIfInUse "$APPDATA\obs-studio\plugins\studiohost\studiohost.dll"
    !insertmacro StopIfInUse "$APPDATA\obs-studio\plugins\studiohost\bin\64bit\studiohost.dll"
  ${EndIf}

  ; Remove every copy this OBS could load, so that an update or an OBS upgrade never leaves two.
  ; Settings are elsewhere, in the user's AppData. A portable OBS never touches the copy in ProgramData,
  ; which belongs to another OBS.
  !insertmacro RemoveFromObsFolder "$INSTDIR"
  ${If} $Portable == 1
    RMDir /r "$INSTDIR\plugins\studiohost"
  ${Else}
    RMDir /r "$APPDATA\obs-studio\plugins\studiohost"
  ${EndIf}

  DetailPrint "Found OBS Studio $ObsVersion. Installing to $ModuleDir"
  SetOutPath "$ModuleDir"
  File "${PAYLOAD}\studiohost.dll"
  File /nonfatal "${PAYLOAD}\studiohost.pdb"
  SetOutPath "$DataDir"
  File /r "${PAYLOAD}\data\*"

  ${If} $Portable == 0
    WriteUninstaller "$DataDir\uninstall.exe"
    WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayName" "Studio Host for OBS"
    WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKLM "${UNINSTALL_KEY}" "Publisher" "Callstrom Code Works"
    WriteRegStr HKLM "${UNINSTALL_KEY}" "UninstallString" '"$DataDir\uninstall.exe"'
    WriteRegStr HKLM "${UNINSTALL_KEY}" "QuietUninstallString" '"$DataDir\uninstall.exe" /S'
    WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoRepair" 1
  ${EndIf}
SectionEnd

Section "Check for updates automatically" SecUpdates
SectionEnd

; Passes the choice to Studio Host, which sets up the background check for each Windows user when OBS
; starts. The setting in the dock, once used, takes precedence.
Section "-choice"
  StrCpy $1 "false"
  ${If} ${SectionIsSelected} ${SecUpdates}
    StrCpy $1 "true"
  ${EndIf}
  FileOpen $0 "$DataDir\install.json" w
  FileWrite $0 '{"checkForUpdates": $1}$\r$\n'
  FileClose $0
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "The Studio Host plugin for OBS."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecUpdates} "Asks GitHub about once a day, also while OBS is closed, and downloads new versions. You choose when to install them."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

; Starts from the choice made in the last install.
Function ReadUpdatesChoice
  ${If} $ChoiceRead == 1
    Return
  ${EndIf}
  StrCpy $ChoiceRead 1
  ClearErrors
  FileOpen $0 "$DataDir\install.json" r
  ${IfNot} ${Errors}
    FileRead $0 $1
    FileClose $0
    StrCpy $1 $1 24
    ${If} $1 == '{"checkForUpdates": fals'
      !insertmacro UnselectSection ${SecUpdates}
    ${EndIf}
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NOUPDATES" $1
  ${IfNot} ${Errors}
    !insertmacro UnselectSection ${SecUpdates}
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext all
  SetRegView 64
FunctionEnd

Section Uninstall
  !insertmacro StopIfInUse "$APPDATA\obs-studio\plugins\studiohost\studiohost.dll"
  !insertmacro StopIfInUse "$APPDATA\obs-studio\plugins\studiohost\bin\64bit\studiohost.dll"
  ; The background update checks of every Windows user (update-schedule.js makes them).
  nsExec::Exec `powershell.exe -NoProfile -NonInteractive -Command "Get-ScheduledTask -TaskName 'Studio Host update check*' | Unregister-ScheduledTask -Confirm:$$false"`
  Pop $0
  RMDir /r "$APPDATA\obs-studio\plugins\studiohost"
  DeleteRegKey HKLM "${UNINSTALL_KEY}"
SectionEnd
