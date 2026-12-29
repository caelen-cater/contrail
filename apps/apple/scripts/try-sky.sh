#!/bin/sh
# The living sky (ContrailSky/SkyWindow.swift), which every other test leaves out: on this Mac as a display, and, when the app for
# iPhone is built, on an iPad and an iPhone in simulators. Needs the apps (build.sh ContrailMac, build.sh ContrailPhone) and films in build/media.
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

# First the app decides by itself. Where that means pictures, it is told to draw the living sky with whatever there is.
try() { # the name of the set, a command that takes a picture, and one that starts the app with some more settings
  name=$1 picture=$2 begin=$3 mode=CONTRAIL_SKY=moving
  $begin CONTRAIL_HOUR=17.6 CONTRAIL_SKY=moving
  bun scripts/tell.ts $display link > /dev/null || failed=1
  answer=0
  JUDGE=1 bun scripts/sky.ts $display $sender http://127.0.0.1:$films "$name" -- $picture || answer=$?
  if [ $answer = 4 ]; then
    echo "SKIPPED  $name: no page can draw a living sky here, and the finished picture has stayed"
    return
  fi
  [ $answer = 0 ] || mode=CONTRAIL_SKY=living
  $begin CONTRAIL_HOUR=17.6 $mode
  bun scripts/tell.ts $display link > /dev/null || failed=1
  bun scripts/sky.ts $display $sender http://127.0.0.1:$films "$name" -- $picture || failed=1
}
all="CONTRAIL_FORGET=1 CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display CONTRAIL_NAME=Kitchen CONTRAIL_PLACE=52.37,4.9 CONTRAIL_WEATHER=2,48,14 CONTRAIL_SHOWN=contrail.sh"

echo "== this Mac as a display  $(date -u +%H:%M:%S)"
printf '#!/bin/sh\nscreencapture -x "%s/$1.png"\n' "$pictures" > build/picture-mac.sh
chmod +x build/picture-mac.sh
one=
start_mac() {
  [ -z "$one" ] || { kill "$one" 2>/dev/null; wait "$one" 2>/dev/null; } || true
  env $all CONTRAIL_WINDOW=1 "$@" "$mac" > build/sky-mac.log 2>&1 &
  one=$!
}
try mac-sky build/picture-mac.sh start_mac
[ $answer = 4 ] ||
# Other weathers and the other place, one after the other, as somebody would see them who looks at the display for a while.
for view in ground:63,100,8:rain ground:0,5,9:clear above:2,48,14:above; do
  rest=${view#*:}
  start_mac CONTRAIL_HOUR=17.6 $mode CONTRAIL_VIEW=${view%%:*} CONTRAIL_WEATHER=${rest%%:*}
  bun scripts/tell.ts $display link > /dev/null || failed=1
  LOOK=1 bun scripts/sky.ts $display $sender http://127.0.0.1:$films "mac-sky-${rest#*:}" -- build/picture-mac.sh || failed=1
done
kill $one 2>/dev/null || true
tail -5 build/sky-mac.log

if [ -d "$app" ]; then
  start_simulator() { scripts/in-simulator.sh $app "$device" $all "$@" > /dev/null; }
  for one in "pad:iPad Air 11-inch (M4)" "phone:iPhone 17"; do
    name=${one%%:*} device=$(scripts/simulator.sh iOS "${one#*:}")
    echo "== an ${one#*:}  $(date -u +%H:%M:%S)"
    printf '#!/bin/sh\nxcrun simctl io "%s" screenshot "%s/$1.png"\n' "$device" "$pictures" > build/picture-$name.sh
    chmod +x build/picture-$name.sh
    try "$name-sky" build/picture-$name.sh start_simulator
    [ $answer = 4 ] || {
      xcrun simctl io "$device" recordVideo --codec h264 --force "$pictures/${one%%:*}-sky.mp4" > /dev/null 2>&1 &
      film=$!
      sleep 14
      kill -INT $film && wait $film || true
    }
    # Another app in front of it for a while, and back.
    xcrun simctl launch "$device" com.apple.Preferences > /dev/null && sleep 8
    xcrun simctl launch "$device" sh.contrail.app > /dev/null
    BACK=1 bun scripts/sky.ts $display $sender http://127.0.0.1:$films "${one%%:*}-sky" -- build/picture-${one%%:*}.sh || failed=1
    xcrun simctl terminate "$device" sh.contrail.app 2>/dev/null || true
    xcrun simctl shutdown "$device" || true
  done
fi
exit $failed
