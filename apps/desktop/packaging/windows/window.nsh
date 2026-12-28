; The window of the installer: white, with the logo, one line and a bar, in place of a wizard.
; Numbers are pixels at 96 to the inch.

!define WIDTH 440
!define HEIGHT 224
!define SWP_NOZORDER 4

Var Dpi

; Puts <window> at <x> <y> with <width> <height>. Uses $5 to $8.
!macro PLACE WINDOW X Y W H
    IntOp $5 ${X} * $Dpi
    IntOp $5 $5 / 96
    IntOp $6 ${Y} * $Dpi
    IntOp $6 $6 / 96
    IntOp $7 ${W} * $Dpi
    IntOp $7 $7 / 96
    IntOp $8 ${H} * $Dpi
    IntOp $8 $8 / 96
    System::Call "user32::SetWindowPos(p ${WINDOW}, p 0, i r5, i r6, i r7, i r8, i ${SWP_NOZORDER})"
!macroend
!define Place "!insertmacro PLACE"

!macro WINDOW UN
; Takes away what a wizard has, and gives the window its size.
Function ${UN}Tidy
    System::Call "user32::GetDC(p 0) p.r1"
    System::Call "gdi32::GetDeviceCaps(p r1, i 88) i.r0"
    System::Call "user32::ReleaseDC(p 0, p r1)"
    StrCpy $Dpi $0

    ; Every child of the window except 1018, where the page goes.
    StrCpy $0 0
    ${Do}
        FindWindow $0 "" "" $HWNDPARENT $0
        ${If} $0 == 0
            ${ExitDo}
        ${EndIf}
        System::Call "user32::GetDlgCtrlID(p r0) i.r1"
        ${If} $1 != 1018
            ShowWindow $0 ${SW_HIDE}
        ${EndIf}
    ${Loop}
    SetCtlColors $HWNDPARENT "" FFFFFF

    ; This is the size of the inside. The frame comes on top.
    IntOp $3 ${WIDTH} * $Dpi
    IntOp $3 $3 / 96
    IntOp $4 ${HEIGHT} * $Dpi
    IntOp $4 $4 / 96
    System::Call "*(i 0, i 0, i r3, i r4) p.r2"
    System::Call "user32::GetWindowLong(p $HWNDPARENT, i -16) i.r5"
    System::Call "user32::AdjustWindowRect(p r2, i r5, i 0)"
    System::Call "*$2(i.r5, i.r6, i.r7, i.r8)"
    System::Free $2
    IntOp $7 $7 - $5
    IntOp $8 $8 - $6
    System::Call "user32::GetSystemMetrics(i 0) i.r5"
    IntOp $5 $5 - $7
    IntOp $5 $5 / 2
    System::Call "user32::GetSystemMetrics(i 1) i.r6"
    IntOp $6 $6 - $8
    IntOp $6 $6 / 2
    System::Call "user32::SetWindowPos(p $HWNDPARENT, p 0, i r5, i r6, i r7, i r8, i ${SWP_NOZORDER})"
FunctionEnd

Function ${UN}Arrange
    FindWindow $0 "#32770" "" $HWNDPARENT
    SetCtlColors $0 "" FFFFFF
    ${Place} $0 0 0 ${WIDTH} ${HEIGHT}
    ; The list of files, and the button for it.
    GetDlgItem $1 $0 1016
    ShowWindow $1 ${SW_HIDE}
    GetDlgItem $1 $0 1027
    ShowWindow $1 ${SW_HIDE}

    GetDlgItem $1 $0 1006
    SetCtlColors $1 4B6274 FFFFFF
    ${Place} $1 48 124 344 22
    GetDlgItem $1 $0 1004
    ${Place} $1 48 156 344 4
    ; Without the look of Windows' own bars, which cannot be coloured.
    System::Call "uxtheme::SetWindowTheme(p r1, w '', w '')"
    System::Call "user32::GetWindowLong(p r1, i -20) i.r2"
    IntOp $2 $2 & 0xFFFDFDFF
    System::Call "user32::SetWindowLong(p r1, i -20, i r2)"
    SendMessage $1 ${PBM_SETBARCOLOR} 0 0x00A6B814
    SendMessage $1 ${PBM_SETBKCOLOR} 0 0x00F5F1EA

    ; The logo, in the size that fits this screen, as Windows is bad at shrinking.
    InitPluginsDir
    StrCpy $2 "2x"
    ${If} $Dpi <= 96
        StrCpy $2 "1x"
        File "/oname=$PLUGINSDIR\logo.bmp" "logo-1x.bmp"
    ${ElseIf} $Dpi <= 144
        File "/oname=$PLUGINSDIR\logo.bmp" "logo-1.5x.bmp"
    ${Else}
        File "/oname=$PLUGINSDIR\logo.bmp" "logo-2x.bmp"
    ${EndIf}
    IntOp $3 189 * $Dpi
    IntOp $3 $3 / 96
    IntOp $4 48 * $Dpi
    IntOp $4 $4 / 96
    ; WS_CHILD, WS_VISIBLE and SS_BITMAP. LR_LOADFROMFILE.
    System::Call "user32::CreateWindowEx(i 0, t 'STATIC', t '', i 0x5000000E, i 0, i 0, i r3, i r4, p r0, p 0, p 0, p 0) p.r1"
    System::Call "user32::LoadImage(p 0, t '$PLUGINSDIR\logo.bmp', i 0, i r3, i r4, i 0x10) p.r2"
    SendMessage $1 ${STM_SETIMAGE} 0 $2
    ${Place} $1 48 52 189 48
FunctionEnd
!macroend
!insertmacro WINDOW ""
!insertmacro WINDOW "un."
