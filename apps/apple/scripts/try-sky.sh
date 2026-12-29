#!/bin/sh
# The living sky (ContrailSky/SkyWindow.swift), which every other test leaves out: on this Mac as a display, and, when the app for
# iPhone is built, on an iPad and an iPhone in simulators. They are told to draw it whatever it costs, because a rented Mac
# has a graphics card in name only. Needs the apps (build.sh ContrailMac, build.sh ContrailPhone) and films in build/media.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
built=build/derived/Build/Products
mac=$built/Debug/Contrail.app/Contents/MacOS/Contrail
app=$built/Debug-iphonesimulator/Contrail.app
pictures=$PWD/build/pictures
display=9110 sender=9111 relay=8394 films=8395
mkdir -p "$pictures" build/relay-sky
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay-sky bun "$root/relay/bun/src/main.ts" > build/relay-sky.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films-sky.log 2>&1 &
pids="$pids $!"
system_profiler SPDisplaysDataType 2>/dev/null | grep -E 'Chipset|Metal|VRAM' || true
CONTRAIL_FORGET=1 CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$sender "$mac" > build/sky-sender.log 2>&1 &
pids="$pids $!"
failed=0

try() { # the name of the set, and how a picture is taken
  name=$1
  shift
  bun scripts/tell.ts $display link > /dev/null || failed=1
  bun scripts/sky.ts $display $sender http://127.0.0.1:$films "$name" -- "$@" || failed=1
}

echo "== this Mac as a display  $(date -u +%H:%M:%S)"
printf '#!/bin/sh\nscreencapture -x "%s/$1.png"\n' "$pictures" > build/picture-mac.sh
chmod +x build/picture-mac.sh
start_mac() { env CONTRAIL_FORGET=1 CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 "CONTRAIL_NAME=Meeting room" CONTRAIL_PLACE=52.37,4.9 CONTRAIL_WEATHER=2,48,14 CONTRAIL_SHOWN=contrail.sh "$@" "$mac" > build/sky-mac.log 2>&1 & one=$!; }
start_mac CONTRAIL_SKY=living CONTRAIL_HOUR=17.6
try mac-sky build/picture-mac.sh
kill $one 2>/dev/null || true
start_mac CONTRAIL_HOUR=13
JUDGE=1 try mac-sky build/picture-mac.sh
kill $one 2>/dev/null || true
tail -5 build/sky-mac.log

if [ -d "$app" ]; then
  for one in "pad:iPad Air 11-inch (M4)" "phone:iPhone 17"; do
    name=${one%%:*} device=$(scripts/simulator.sh iOS "${one#*:}")
    echo "== an ${one#*:}  $(date -u +%H:%M:%S)"
    printf '#!/bin/sh\nxcrun simctl io "%s" screenshot "%s/$1.png"\n' "$device" "$pictures" > build/picture-$name.sh
    chmod +x build/picture-$name.sh
    scripts/in-simulator.sh $app "$device" CONTRAIL_FORGET=1 CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display "CONTRAIL_NAME=Front desk" CONTRAIL_PLACE=52.37,4.9 CONTRAIL_WEATHER=2,48,14 CONTRAIL_SHOWN=contrail.sh CONTRAIL_SKY=living CONTRAIL_HOUR=17.6
    try "$name-sky" build/picture-$name.sh
    if [ $name = pad ]; then
      # Another app in front of it for a while, and back.
      xcrun simctl launch "$device" com.apple.Preferences > /dev/null && sleep 8
      xcrun simctl launch "$device" sh.contrail.app > /dev/null
      BACK=1 bun scripts/sky.ts $display $sender http://127.0.0.1:$films "$name-sky" -- build/picture-$name.sh || failed=1
    fi
    xcrun simctl terminate "$device" sh.contrail.app 2>/dev/null || true
    xcrun simctl shutdown "$device" || true
  done
fi
exit $failed
