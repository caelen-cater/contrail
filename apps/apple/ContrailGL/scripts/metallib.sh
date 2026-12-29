#!/bin/sh
# Compiles the programs that tools/make.mjs has left in <folder>/metal, for gl-try. In an app Xcode does it.
#
#   metallib.sh <folder> [macosx|appletvos|appletvsimulator]
#   metallib.sh <folder> macosx <way> <word>     only those with this word in their text once more, in another way: exact, precise, plain
set -eu
folder=$1 sdk=${2:-macosx} way=${3:-plain} word=${4:-}
air=$folder/air-$sdk from=$folder/metal
mkdir -p "$air"
case $sdk in macosx) least=-mmacosx-version-min=14.0 ;; appletvos) least=-mtvos-version-min=17.0 ;; *) least=-mtvos-simulator-version-min=17.0 ;; esac
more=-O2
case $way in
  exact) more=-fno-fast-math ;;
  precise) from=$folder/metal-precise; rm -rf "$from"; mkdir "$from"; for file in "$folder"/metal/*.metal; do sed 's/fast::/precise::/g' "$file" > "$from/$(basename "$file")"; done ;;
  sed:*) from=$folder/metal-changed; rm -rf "$from"; mkdir "$from"; for file in "$folder"/metal/*.metal; do sed -f "$(dirname "$0")/ways/${way#sed:}.sed" "$file" > "$from/$(basename "$file")"; done ;;
esac
{ if [ -n "$word" ]; then grep -l -- "$word" "$from"/*.metal; else ls "$from"/*.metal; fi; } | xargs -P 4 -n 6 sh -c 'sdk=$0 least=$1 into=$2 more=$3; shift 3; for file; do xcrun -sdk "$sdk" metal -c "$least" $more -w "$file" -o "$into/$(basename "$file" .metal).air" || echo "$file" >> "$into/failed"; done' "$sdk" "$least" "$air" "$more"
[ ! -f "$air/failed" ] || { cat "$air/failed"; exit 1; }
xcrun -sdk "$sdk" metallib -o "$folder/try/engine.metallib" "$air"/*.air
ls -la "$folder/try/engine.metallib"
