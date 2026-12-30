#!/bin/sh
# The living sky of the Apple TV app (ContrailGL), which try-tv.sh leaves out: by day, in the evening, in other weathers and above the
# clouds, and that it goes for a film and comes back. Needs the apps (build.sh ContrailTV with the engine made before, build.sh ContrailMac) and
# films in build/media.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
built=build/derived/Build/Products
app=$built/Debug-appletvsimulator/Contrail.app
device=${TV:-Apple TV 4K (3rd generation) (at 1080p)}
pictures=$PWD/build/pictures
display=9120 sender=9121 relay=8396 films=8397
mkdir -p "$pictures" build/relay-tv-sky
[ -d "$app/engine" ] || { echo 'This app was built without the engine: bun ContrailGL/tools/make.mjs, then scripts/generate.sh' >&2; exit 1; }
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay-tv-sky bun "$root/relay/bun/src/main.ts" > build/relay-tv-sky.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films-tv-sky.log 2>&1 &
pids="$pids $!"
CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$sender "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/tv-sky-sender.log 2>&1 &
pids="$pids $!"
printf '#!/bin/sh\nxcrun simctl io "%s" screenshot "%s/$1.png" 2>/dev/null\n' "$device" "$pictures" > build/picture-tv-sky.sh
chmod +x build/picture-tv-sky.sh

start() {
  scripts/in-simulator.sh $app "$device" CONTRAIL_FORGET=1 CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$display "CONTRAIL_NAME=Living room" CONTRAIL_PLACE=52.37,4.9 CONTRAIL_WEATHER=2,48,14 CONTRAIL_SHOWN=contrail.sh "$@" > /dev/null
  bun scripts/tell.ts $display link > /dev/null || failed=1
}
sky() { # what sky.ts is told, and the name of the pictures
  env NOPAGE=1 $1 bun scripts/sky.ts $display $sender http://127.0.0.1:$films "$2" -- build/picture-tv-sky.sh
}
failed=0 mode=
# First the app decides by itself. Where that means pictures, it is told to draw the living sky with whatever there is.
start CONTRAIL_HOUR=17.6
sky JUDGE=1 tv-sky || mode=CONTRAIL_SKY=living
start CONTRAIL_HOUR=17.6 $mode
sky '' tv-sky || failed=1
for view in 13:ground:2,48,14:day 17.6:ground:63,100,8:rain 23:ground:0,5,9:night 17.6:above:2,48,14:above; do
  IFS=: read -r hour from weather name <<VIEW
$view
VIEW
  start CONTRAIL_HOUR=$hour CONTRAIL_VIEW=$from CONTRAIL_WEATHER=$weather $mode
  sky LOOK=1 "tv-sky-$name" || failed=1
  # It tries finer steps in its first half minute, and a mistake in one of them ends the app.
  sleep 20
  bun scripts/tell.ts $display state > /dev/null || { echo "FAIL  the app has ended"; failed=1; }
done
scripts/post-mortem.sh $pids
exit $failed
