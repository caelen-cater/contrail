#!/bin/sh
# Compiles the programs that tools/make.mjs has left in <folder>/metal, for gl-try. In an app Xcode does it.
#
#   metallib.sh <folder> [macosx|appletvos|appletvsimulator]
set -eu
folder=$1 sdk=${2:-macosx}
air=$folder/air-$sdk
mkdir -p "$air"
case $sdk in macosx) least=-mmacosx-version-min=14.0 ;; appletvos) least=-mtvos-version-min=17.0 ;; *) least=-mtvos-simulator-version-min=17.0 ;; esac
ls "$folder"/metal/*.metal | xargs -P 4 -n 6 sh -c 'sdk=$0 least=$1 into=$2; shift 2; for file; do xcrun -sdk "$sdk" metal -c "$least" -O2 -w "$file" -o "$into/$(basename "$file" .metal).air" || echo "$file" >> "$into/failed"; done' "$sdk" "$least" "$air"
[ ! -f "$air/failed" ] || { cat "$air/failed"; exit 1; }
xcrun -sdk "$sdk" metallib -o "$folder/try/engine.metallib" "$air"/*.air
ls -la "$folder/try/engine.metallib"
