#!/bin/sh
# Compiles the programs that tools/make.mjs has left in <folder>/metal, for gl-try: metallib.sh <folder> [macosx|appletvos|appletvsimulator]. In an
# app Xcode does it.
set -eu
folder=$1 sdk=${2:-macosx}
mkdir -p "$folder/air-$sdk"
case $sdk in macosx) least=-mmacosx-version-min=14.0 ;; appletvos) least=-mtvos-version-min=17.0 ;; *) least=-mtvos-simulator-version-min=17.0 ;; esac
ls "$folder"/metal/*.metal | xargs -P 4 -n 6 sh -c 'sdk=$0 least=$1 into=$2; shift 2; for file; do xcrun -sdk "$sdk" metal -c "$least" -O2 -w "$file" -o "$into/$(basename "$file" .metal).air" || echo "$file" >> "$into/failed"; done' "$sdk" "$least" "$folder/air-$sdk"
[ ! -f "$folder/air-$sdk/failed" ] || { cat "$folder/air-$sdk/failed"; exit 1; }
xcrun -sdk "$sdk" metallib -o "$folder/try/engine.metallib" "$folder"/air-"$sdk"/*.air
ls -la "$folder/try/engine.metallib"
