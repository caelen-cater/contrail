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
bun scripts/conformance.ts sender --port $sender --file http://127.0.0.1:$films/film.mp4 || failed=1
kill $one 2>/dev/null || true

CONTRAIL_PUPPET=$sender CONTRAIL_WINDOW=1 "$app" > build/panel.log 2>&1 &
panel=$!
pids="$pids $panel"
CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 CONTRAIL_NAME="Meeting room" CONTRAIL_PLACE=52.37,4.9 "$app" > build/display.log 2>&1 &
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
bun scripts/cast.ts $sender $display http://127.0.0.1:$films -- build/picture.sh || failed=1

scripts/try-nearby.sh "$app" http://127.0.0.1:$films || failed=1

# The panel once more, and the settings, in both appearances.
kill $panel 2>/dev/null || true
for look in "panel-dark 1 1" "settings settings" "settings-dark settings 1" "panel-which 1 0 which" "panel-hidden 1 0 hidden" "panel-blocked 1 0 blocked"; do
  set -- $look
  dark=${3:-0}
  [ "$dark" = 1 ] || dark=
  env CONTRAIL_WINDOW="$2" ${dark:+CONTRAIL_DARK=1} CONTRAIL_SCENE="${4:-}" "$app" > /dev/null 2>&1 &
  one=$!
  sleep 5
  build/picture.sh "$1" 2>/dev/null
  kill $one 2>/dev/null || true
done

# The pages of the system's settings that the panel's buttons open, by the names that the system has for them.
open 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork' || true
sleep 20
osascript -e 'tell application "System Settings" to get name of anchors of pane id "com.apple.settings.PrivacySecurity.extension"' > build/anchors.txt 2>&1 &
one=$!
sleep 15
kill $one 2>/dev/null || true
for page in Privacy_LocalNetwork Privacy_ScreenCapture; do
  if grep -q $page build/anchors.txt; then echo "pass  the settings have a page $page"; else echo "not seen: a page $page in the settings. $(head -c 300 build/anchors.txt)"; fi
done

tail -20 build/sender.log build/panel.log build/display.log
scripts/post-mortem.sh $pids
exit $failed
