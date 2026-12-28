# Puts the desktop app and the display that it starts into one installer, with the list of the
# libraries that it fetches. It needs NSIS, and GStreamer from get-gstreamer.ps1.
#
#   bun install; bun run --cwd apps/desktop build
#   bash core/without-paths.sh cargo build --release -p contrail-desktop -p contrail-receiver -p contrail-fetch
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
$fetch = "$target\release\contrail-fetch.exe"
$options = @()
if ($env:CONTRAIL_SIGN) {
    foreach ($program in "$target\windows\contrail.exe", "$target\windows\contrail-receiver.exe", $fetch) {
        cmd /c "$env:CONTRAIL_SIGN `"$program`""
        if ($LASTEXITCODE) { throw "$program could not be signed" }
    }
    $options += "/DSIGN=$env:CONTRAIL_SIGN"
}
makensis /V2 @options "/DVERSION=$version" "/DFOLDER=$target\windows" "/DFILES=$target\windows.nsh" "/DLIST=$target\windows.list" "/DFETCH=$fetch" "/DOUT=$out\Contrail-$version-setup.exe" "$here\installer.nsi"
if ($LASTEXITCODE) { throw 'the installer could not be made' }
Get-Item "$out\*.exe" | Format-Table Name, Length
