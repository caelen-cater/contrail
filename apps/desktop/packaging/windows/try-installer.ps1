# Installs Contrail on a computer that has never seen it, looks at it, installs it again over
# itself, and takes it away.
#
#   try-installer.ps1 <installer> <folder for pictures> [-Leave]
param([string]$Installer, [string]$Pictures, [switch]$Leave)
$ErrorActionPreference = 'Stop'
$home_ = "$env:LOCALAPPDATA\Programs\Contrail"
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Contrail'
New-Item -ItemType Directory -Force $Pictures | Out-Null
Add-Type -AssemblyName System.Drawing, System.Windows.Forms

function Shot([string]$name) {
    $size = [Windows.Forms.SystemInformation]::PrimaryMonitorSize
    $picture = New-Object Drawing.Bitmap $size.Width, $size.Height
    [Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $size)
    $picture.Save("$Pictures\$name.png")
}
function Check([string]$what, $is) { if (-not $is) { throw "no: $what" }; "ok    $what" }
function Wait-For([string]$what, [scriptblock]$test, [int]$seconds = 60) {
    foreach ($i in 1..($seconds * 5)) { if (& $test) { return "ok    $what" }; Start-Sleep -Milliseconds 200 }
    Shot 'failed'
    throw "waited $seconds seconds for: $what"
}

# With a way to the internet that leads nowhere.
$env:HTTPS_PROXY = 'http://127.0.0.1:9'
$alone = Start-Process $Installer '/S' -PassThru -Wait
Remove-Item Env:HTTPS_PROXY
Check 'without the internet it gives up' ($alone.ExitCode -eq 3)
Check 'and leaves nothing behind' (-not ((Test-Path $home_) -or (Test-Path $key)))

Check 'no GStreamer on this computer' (-not (Get-Command gst-inspect-1.0 -ErrorAction SilentlyContinue))
$setup = Start-Process $Installer -PassThru
Start-Sleep -Milliseconds 1800
Shot 'installer-1'
foreach ($i in 2..6) { Start-Sleep -Milliseconds 1500; if (-not $setup.HasExited) { Shot "installer-$i" } }
Wait-For 'the installer ends' { $setup.HasExited } 180
if ($setup.ExitCode) { Get-Content "$env:TEMP\Contrail-setup.log" -ErrorAction SilentlyContinue }
Check 'the installer was content' ($setup.ExitCode -eq 0)
Wait-For 'the window of the app' { (Get-Process contrail -ErrorAction SilentlyContinue).MainWindowTitle -eq 'Contrail' }
Start-Sleep 5
Shot 'app'
Check 'the app is still there' (Get-Process contrail -ErrorAction SilentlyContinue)
Check 'it is in the Start menu' (Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Contrail.lnk")
Check 'it is in the list of programs' ((Get-ItemProperty $key).DisplayName -eq 'Contrail')
Check 'it opens contrail:// links' ((Get-ItemProperty 'HKCU:\Software\Classes\contrail\shell\open\command').'(default)' -like '*contrail.exe" "%1"')
Check 'the licences are there' ((Get-Item "$home_\Licences.txt").Length -gt 100000)
'{0} files, {1:n0} MB' -f (Get-ChildItem $home_ -Recurse -File).Count, ((Get-ChildItem $home_ -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)

# It makes a browser of its own too, once it is a display.
Start-Process "$home_\contrail.exe" '--display' -Wait
Wait-For 'the browser of the display' { Test-Path "$env:LOCALAPPDATA\Contrail\Browser\*" }

# A person can have switched on "Start with the computer".
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (-not (Test-Path $run)) { New-Item $run -Force | Out-Null }
Set-ItemProperty $run Contrail "`"$home_\contrail.exe`" --hidden"
$again = Start-Process $Installer '/S' -PassThru -Wait
Check 'it installs over itself while it runs' ($again.ExitCode -eq 0)
Check 'it still starts with the computer' ((Get-ItemProperty $run).Contrail)
Check 'the programs are there' ((Test-Path "$home_\contrail.exe") -and (Test-Path "$home_\contrail-receiver.exe"))
Check 'the display answers' ((& "$home_\contrail-receiver.exe" --version) -like 'contrail-receiver *')
if ($Leave) { return }

$gone = Start-Process "$home_\Uninstall.exe" '/S' -PassThru -Wait
Check 'the uninstaller was content' ($gone.ExitCode -eq 0)
Wait-For 'the folder is gone' { -not (Test-Path $home_) } 20
Check 'its browser has left nothing' (-not ((Test-Path "$env:LOCALAPPDATA\sh.contrail.Desktop") -or (Test-Path "$env:LOCALAPPDATA\Contrail\Browser")))
Check 'the settings and the known displays are kept' (Test-Path "$env:LOCALAPPDATA\Contrail\*")
Check 'the list of programs has forgotten it' (-not (Test-Path $key))
Check 'nothing opens contrail:// any more' (-not (Test-Path 'HKCU:\Software\Classes\contrail'))
Check 'it does not start with the computer any more' (-not (Get-ItemProperty $run).Contrail)
