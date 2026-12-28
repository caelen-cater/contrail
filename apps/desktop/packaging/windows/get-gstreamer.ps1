# Installs GStreamer, from the installer that its own project makes, to build with and to
# take the libraries from that go into ours.
#
#   apps\desktop\packaging\windows\get-gstreamer.ps1 [folder]
param([string]$To = 'C:\gstreamer')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$version = '1.28.10'
$hash = '7c43ad886d746267f818e84aeaddafca1f7d41099a35ef0762b7bef181d3df11'
$name = "gstreamer-1.0-msvc-x86_64-$version.exe"

if (-not (Test-Path "$To\bin\gstreamer-1.0-0.dll")) {
    $installer = Join-Path ([IO.Path]::GetTempPath()) $name
    curl.exe --fail --silent --show-error --location --retry 5 --output $installer "https://gstreamer.freedesktop.org/data/pkg/windows/$version/msvc/$name"
    if ($LASTEXITCODE) { throw 'GStreamer could not be downloaded' }
    if ((Get-FileHash $installer).Hash -ne $hash) { throw 'this is not the installer that we know' }
    $log = "$installer.log"
    $done = Start-Process $installer -Wait -PassThru -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/ALLUSERS', '/TYPE=devel', "/DIR=$To", "/LOG=$log"
    if ($done.ExitCode) { Get-Content $log -Tail 40; throw "the installer ended with $($done.ExitCode)" }
    Remove-Item $installer
    # Two gigabytes less, for whoever keeps the folder.
    Get-ChildItem $To -Recurse -Include *.pdb, *_static.lib, *.a -File | Remove-Item
}
foreach ($line in "GSTREAMER_ROOT=$To", "PKG_CONFIG=$To\bin\pkg-config.exe", "PKG_CONFIG_PATH=$To\lib\pkgconfig") {
    if ($env:GITHUB_ENV) { Add-Content $env:GITHUB_ENV $line } else { Write-Output "`$env:$($line -replace '=', ' = ''')'" }
}
if ($env:GITHUB_PATH) { Add-Content $env:GITHUB_PATH "$To\bin" }
