# Puts the desktop app, the display that it starts and the libraries that they need into one
# installer. It needs NSIS, and GStreamer from get-gstreamer.ps1.
#
#   bun install; bun run --cwd apps/desktop build
#   cargo build --release -p contrail-desktop -p contrail-receiver
#   apps\desktop\packaging\windows\build-installer.ps1 [folder for the installer]
#
# CONTRAIL_SIGN is a command that signs the file whose name comes after it. README.md says
# more. Without it nothing is signed.
param([string]$To = 'dist')
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = (Resolve-Path "$here\..\..\..\..").Path
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$root\target" }
$version = [regex]::Match((Get-Content "$root\Cargo.toml" -Raw), '(?m)^version = "(.+)"').Groups[1].Value
New-Item -ItemType Directory -Force $To | Out-Null
$out = (Resolve-Path $To).Path

bun "$here\stage.ts" "$target\release" $env:GSTREAMER_ROOT "$target\windows"
if ($LASTEXITCODE) { throw 'the files could not be put together' }
$options = @()
if ($env:CONTRAIL_SIGN) {
    foreach ($program in 'contrail.exe', 'contrail-receiver.exe') {
        cmd /c "$env:CONTRAIL_SIGN `"$target\windows\$program`""
        if ($LASTEXITCODE) { throw "$program could not be signed" }
    }
    $options += "/DSIGN=$env:CONTRAIL_SIGN"
}
makensis /V2 @options "/DVERSION=$version" "/DFOLDER=$target\windows" "/DFILES=$target\windows.nsh" "/DOUT=$out\Contrail-$version-setup.exe" "$here\installer.nsi"
if ($LASTEXITCODE) { throw 'the installer could not be made' }
Get-Item "$out\*.exe" | Format-Table Name, Length
