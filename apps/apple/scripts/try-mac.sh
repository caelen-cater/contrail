#!/bin/sh
# Runs the Mac app: the conformance suite as a sender and as a display, and pictures of its panel. Needs a build
# (build.sh ContrailMac) and films (media.ts) in build/media.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
app=build/derived/Build/Products/Debug/Contrail.app/Contents/MacOS/Contrail
pictures=$PWD/build/pictures
display=9100 sender=9101 relay=8391 films=8392
mkdir -p "$pictures" build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films.log 2>&1 &
pids="$pids $!"
export CONTRAIL_FORGET=1 CONTRAIL_SITE=http://localhost:$relay

failed=0
CONTRAIL_PUPPET=$sender "$app" > build/sender.log 2>&1 &
one=$!
pids="$pids $one"
bun scripts/conformance.ts sender --port $sender || failed=1
kill $one 2>/dev/null || true

CONTRAIL_PUPPET=$sender CONTRAIL_WINDOW=1 "$app" > build/panel.log 2>&1 &
pids="$pids $!"
CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 "CONTRAIL_NAME=Meeting room" CONTRAIL_PLACE=52.37,4.9 "$app" > build/display.log 2>&1 &
pids="$pids $!"
bun scripts/tell.ts $display link > /dev/null || failed=1
sleep 5
screencapture -x "$pictures/mac-start.png" || true
bun scripts/conformance.ts receiver --port $display --site http://localhost:$relay --media http://127.0.0.1:$films/film.mp4 || failed=1
cat > build/picture.sh <<PICTURE
#!/bin/sh
screencapture -x "$pictures/mac-\$1.png"
PICTURE
chmod +x build/picture.sh
FILE=$PWD/build/media/film.mp4 bun scripts/cast.ts $sender $display http://127.0.0.1:$films -- build/picture.sh || failed=1
tail -20 build/sender.log build/panel.log build/display.log
exit $failed
