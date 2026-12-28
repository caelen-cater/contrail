; The installer: for one person, without an administrator and without questions. It shows
; how far it is, and then the program.
;
;   makensis -DVERSION=0.1.0 -DFOLDER=<folder> -DFILES=<list> -DOUT=<file> installer.nsi
;
; `stage.ts` makes the folder and the list. All three have to be whole paths.
;
; /S installs without a window, and /D=<folder>, last on the line, says where.

Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define NAME "Contrail"
!define PROGRAM "contrail.exe"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Contrail"
!define WEBVIEW "Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

; The uninstaller is only there once NSIS has made it, so NSIS has to have it signed.
!ifdef SIGN
    !uninstfinalize '${SIGN} "%1"' = 0
    !finalize '${SIGN} "%1"' = 0
!endif

!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include x64.nsh
!include WinVer.nsh

Name "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Contrail"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
BrandingText " "
SetFont "Segoe UI" 10
ShowInstDetails nevershow
ShowUninstDetails nevershow
AutoCloseWindow true

VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "Installs Contrail"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Caelen Cater, Apache-2.0"

!define MUI_ICON "..\..\icons\icon.ico"
!define MUI_UNICON "..\..\icons\icon.ico"
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"
!define MUI_CUSTOMFUNCTION_GUIINIT Tidy
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.Tidy
!define MUI_PAGE_CUSTOMFUNCTION_SHOW Arrange
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.Arrange
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!include window.nsh

Caption "Contrail"
UninstallCaption "Contrail"

Function .onInit
    ${IfNot} ${RunningX64}
    ${OrIfNot} ${AtLeastWin10}
        MessageBox MB_ICONSTOP "Contrail needs Windows 10 or 11 on a 64-bit computer." /SD IDOK
        Abort
    ${EndIf}
FunctionEnd

; Ends the program and the display that it may have started, so that their files can be
; replaced.
!macro END_IT UN
Function ${UN}EndIt
    ${IfNot} ${FileExists} "$INSTDIR\${PROGRAM}"
        Return
    ${EndIf}
    nsExec::Exec '"$INSTDIR\${PROGRAM}" --quit'
    Pop $0
    StrCpy $1 0
    ${Do}
        ClearErrors
        FileOpen $0 "$INSTDIR\${PROGRAM}" a
        ${IfNot} ${Errors}
            FileClose $0
            ${ExitDo}
        ${EndIf}
        ${If} $1 > 40
            MessageBox MB_ICONSTOP "Contrail is still running. Quit it from its icon in the taskbar, then start this again." /SD IDOK
            Abort
        ${EndIf}
        Sleep 250
        IntOp $1 $1 + 1
    ${Loop}
    ; One that was started by hand.
    nsExec::Exec 'taskkill /IM contrail-receiver.exe /F'
    Pop $0
FunctionEnd
!macroend
!insertmacro END_IT ""
!insertmacro END_IT "un."

Section
    SetDetailsPrint textonly
    DetailPrint "Installing Contrail"
    SetDetailsPrint none
    Call EndIt
    ; The older version knows best what it has put there. It leaves the settings alone.
    ${If} ${FileExists} "$INSTDIR\Uninstall.exe"
        ExecWait '"$INSTDIR\Uninstall.exe" /S /UPGRADE _?=$INSTDIR'
    ${EndIf}
    SetOutPath "$INSTDIR"
    File /r "${FOLDER}\*.*"
    WriteUninstaller "$INSTDIR\Uninstall.exe"

    nsExec::Exec '"$INSTDIR\${PROGRAM}" --register'
    Pop $0
    CreateShortcut "$SMPROGRAMS\Contrail.lnk" "$INSTDIR\${PROGRAM}"

    WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${PROGRAM},0"
    WriteRegStr HKCU "${KEY}" "Publisher" "Contrail"
    WriteRegStr HKCU "${KEY}" "URLInfoAbout" "https://contrail.sh"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
    ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
    WriteRegDWORD HKCU "${KEY}" "EstimatedSize" $0

    ; Windows 11 always has it. A Windows 10 that was never online may not.
    ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\${WEBVIEW}" "pv"
    ${If} $0 == ""
        ReadRegStr $0 HKCU "Software\${WEBVIEW}" "pv"
    ${EndIf}
    ${If} $0 == ""
        MessageBox MB_ICONINFORMATION "Contrail draws its windows with WebView2, and this computer has none.$\r$\n$\r$\nInstall it from microsoft.com/edge/webview2, then open Contrail." /SD IDOK
        Return
    ${EndIf}
    ${IfNot} ${Silent}
        Exec '"$INSTDIR\${PROGRAM}"'
    ${EndIf}
SectionEnd

Section Uninstall
    SetDetailsPrint textonly
    DetailPrint "Removing Contrail"
    SetDetailsPrint none
    Call un.EndIt
    ClearErrors
    ${GetParameters} $0
    ${GetOptions} $0 "/UPGRADE" $1
    ${If} ${Errors}
        nsExec::Exec '"$INSTDIR\${PROGRAM}" --unregister'
        Pop $0
        Delete "$SMPROGRAMS\Contrail.lnk"
        DeleteRegKey HKCU "${KEY}"
        Delete "$INSTDIR\Uninstall.exe"
        ; Someone who installs it again wants to find their displays.
        MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Forget the settings and the displays that this computer knows as well?" /SD IDNO IDNO kept
        RMDir /r "$APPDATA\Contrail"
        RMDir /r "$LOCALAPPDATA\Contrail"
        RMDir /r "$LOCALAPPDATA\sh.contrail.Desktop"
        kept:
    ${EndIf}
    ; A list of exactly what was put there. The folder may have something of somebody else's.
    !include "${FILES}"
    RMDir "$INSTDIR"
SectionEnd
