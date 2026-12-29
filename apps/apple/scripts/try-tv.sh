#!/bin/sh
# Runs the Apple TV app in a simulator: pictures of its home screen at several hours, the conformance suite, and everything
# that the Mac app, the page that sends (apps/web/dist, when it is there) and the app for iPhone can cast to it. Needs the apps (build.sh ContrailTV, build.sh ContrailMac, and
# build.sh ContrailPhone, which is left out when it is not there) and films (media.ts) in build/media.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
device=${TV:-Apple TV 4K (3rd generation) (at 1080p)}
built=build/derived/Build/Products
pictures=$PWD/build/pictures
display=9100 sender=9101 relay=8391 films=8392
mkdir -p "$pictures" build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films.log 2>&1 &
pids="$pids $!"
CONTRAIL_FORGET=1 CONTRAIL_PUPPET=$sender CONTRAIL_SITE=http://localhost:$relay "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/mac.log 2>&1 &
pids="$pids $!"

start() { scripts/in-simulator.sh $built/Debug-appletvsimulator/Contrail.app "$device" CONTRAIL_FORGET=1 CONTRAIL_PUPPET=$display CONTRAIL_SITE=http://localhost:$relay "CONTRAIL_NAME=Living room" "$@"; }
cat > build/picture.sh <<PICTURE
#!/bin/sh
xcrun simctl io "$device" screenshot "$pictures/tv-\$1.png"
PICTURE
chmod +x build/picture.sh

failed=0
home() { # the name of the picture, and how to start
  name=$1
  shift
  start CONTRAIL_PLACE=41.88,-87.63 CONTRAIL_CLOCK=90 CONTRAIL_SHOWN=contrail.sh "$@"
  bun scripts/tell.ts $display link > /dev/null || failed=1
  sleep 6
  build/picture.sh "$name" 2>/dev/null
}
home home-day CONTRAIL_HOUR=13 CONTRAIL_WEATHER=2,48,14
home home-evening CONTRAIL_HOUR=18.5 CONTRAIL_WEATHER=2,48,14
home home-night CONTRAIL_HOUR=23 CONTRAIL_WEATHER=0,5,9
home home-rain CONTRAIL_HOUR=16 CONTRAIL_WEATHER=63,100,8
home home-wide CONTRAIL_HOUR=19.4 CONTRAIL_WEATHER=2,40,12 CONTRAIL_CARD=wide CONTRAIL_DETAIL=detailed

start
bun scripts/conformance.ts receiver --port $display --site http://localhost:$relay --media http://127.0.0.1:$films/film.mp4 || failed=1
bun scripts/cast.ts $sender $display http://127.0.0.1:$films -- build/picture.sh || failed=1

if [ -d "$root/apps/web/dist" ]; then
  echo '== from the page that sends, in Chromium'
  start
  bun scripts/web.ts $display http://127.0.0.1:$films "$PWD/build/media" -- build/picture.sh || failed=1
fi

if [ -d $built/Debug-iphonesimulator/Contrail.app ]; then
  echo '== the same from an iPhone'
  cat > build/picture-phone.sh <<PICTURE
#!/bin/sh
xcrun simctl io "$device" screenshot "$pictures/tv-from-phone-\$1.png"
PICTURE
  chmod +x build/picture-phone.sh
  start
  scripts/in-simulator.sh $built/Debug-iphonesimulator/Contrail.app "$(scripts/simulator.sh iOS 'iPhone 17')" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=9102 CONTRAIL_PATTERN=1 CONTRAIL_SITE=http://localhost:$relay
  bun scripts/cast.ts 9102 $display http://127.0.0.1:$films -- build/picture-phone.sh || failed=1
  echo '== the two together'
  bun scripts/two.ts $sender 9102 $display http://127.0.0.1:$films || failed=1
fi

rm -rf build/remote.xcresult build/remote
xcodebuild test -project Contrail.xcodeproj -scheme ContrailTV -destination "platform=tvOS Simulator,name=$device" -derivedDataPath build/derived \
  -resultBundlePath build/remote.xcresult ARCHS=arm64 CODE_SIGN_IDENTITY=- > build/remote.log 2>&1 || failed=1
grep -E "Test Case.*(passed|failed)|error:" build/remote.log | sort -u | head -40
xcrun xcresulttool export attachments --path build/remote.xcresult --output-path build/remote > /dev/null 2>&1 || true
bun scripts/attachments.ts build/remote "$pictures" tv-remote || true

tail -20 build/mac.log
scripts/post-mortem.sh $pids
exit $failed
