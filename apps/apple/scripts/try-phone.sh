#!/bin/sh
# Runs the app for iPhone and iPad in simulators: the conformance suite in both roles, everything that it can cast to a
# display (the Mac app), what a finger does, and pictures of every scene. Needs both apps (build.sh ContrailPhone,
# build.sh ContrailMac) and films (media.ts) in build/media.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
built=build/derived/Build/Products
app=$built/Debug-iphonesimulator/Contrail.app
pictures=$PWD/build/pictures
display=9100 sender=9102 relay=8391 films=8392
mkdir -p "$pictures" build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films.log 2>&1 &
pids="$pids $!"
CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 CONTRAIL_NAME="Meeting room" "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/display.log 2>&1 &
pids="$pids $!"

phone=$(scripts/simulator.sh iOS 'iPhone 17')
failed=0
# The sky stands still (CONTRAIL_CLOCK) wherever it is not looked at: a simulator draws it without a graphics card.
step() { echo "== $1  $(date -u +%H:%M:%S)"; }

step 'the conformance suite against the app as a sender'
scripts/in-simulator.sh $app "$phone" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=$sender CONTRAIL_PATTERN=1 CONTRAIL_SITE=http://localhost:$relay
bun scripts/conformance.ts sender --port $sender || failed=1

step 'everything that it can cast, to the Mac app as a display'
scripts/in-simulator.sh $app "$phone" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=$sender CONTRAIL_PATTERN=1 CONTRAIL_SITE=http://localhost:$relay
cat > build/picture.sh <<PICTURE
#!/bin/sh
xcrun simctl io "$phone" screenshot "$pictures/cast-\$1.png"
PICTURE
chmod +x build/picture.sh
bun scripts/cast.ts $sender $display http://127.0.0.1:$films -- build/picture.sh || failed=1

step 'a link of the app, as the web page offers it'
link=$(bun scripts/tell.ts $display link)
xcrun simctl openurl "$phone" "$(echo "$link" | sed -E "s|^https?://[^/]*/c/([a-z2-7]+)[^#]*#|contrail://c/\1?r=http%3A%2F%2Flocalhost%3A$relay#|")"
bun scripts/nearby.ts $sender $display opened http://127.0.0.1:$films || failed=1

step 'a display without a site, which is found on the network'
CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_SITE= CONTRAIL_PUPPET=9105 CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 CONTRAIL_NAME="Kitchen" "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/kitchen.log 2>&1 &
kitchen=$!
pids="$pids $kitchen"
bun scripts/nearby.ts $sender 9105 typed http://127.0.0.1:$films || failed=1
kill $kitchen 2>/dev/null || true

step 'what a finger does'
rm -rf build/touch.xcresult build/touch
xcodebuild test -project Contrail.xcodeproj -scheme ContrailPhone -destination "id=$phone" -derivedDataPath build/derived \
  -resultBundlePath build/touch.xcresult ARCHS="${ARCHS:-arm64}" CODE_SIGN_IDENTITY=- > build/touch.log 2>&1 || failed=1
grep -E "Test Case.*(passed|failed)|error:" build/touch.log | sort -u | cut -c1-600 | head -40
xcrun xcresulttool export attachments --path build/touch.xcresult --output-path build/touch > /dev/null 2>&1 || true
bun scripts/attachments.ts build/touch "$pictures" touch || true

step 'pictures'
scripts/gallery.sh $app "$phone" phone 13 light large upright || failed=1
scripts/gallery.sh $app "$phone" phone-dark 18.5 dark large upright || failed=1
scripts/gallery.sh $app "$phone" phone-night 23 dark large upright start code-typed ready || failed=1
scripts/gallery.sh $app "$phone" phone-huge 13 light accessibility-large upright start home code-typed ready number mirror remote settings trouble || failed=1
scripts/gallery.sh $app "$phone" phone-across 13 light large across start home code-typed scan ready number mirror remote camera photo settings || failed=1
xcrun simctl shutdown "$phone"

small=$(scripts/simulator.sh iOS 'iPhone SE (3rd generation)')
scripts/gallery.sh $app "$small" small 13 light large upright start home code-typed scan ready address approve number mirror remote photo settings trouble || failed=1
xcrun simctl shutdown "$small"

step 'an iPad'
pad=$(scripts/simulator.sh iOS 'iPad Air 11-inch (M4)')
scripts/gallery.sh $app "$pad" pad 13 light large upright || failed=1
scripts/gallery.sh $app "$pad" pad-across 18.5 light large across start home code-typed finding-code scan ready approve number mirror camera remote photo settings || failed=1
scripts/gallery.sh $app "$pad" pad-dark 23 dark large across start home code ready remote settings || failed=1

step 'the conformance suite against the iPad as a display'
xcrun simctl ui "$pad" content_size large
scripts/in-simulator.sh $app "$pad" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=9104 CONTRAIL_ROLE=display CONTRAIL_SITE=http://localhost:$relay "CONTRAIL_NAME=Front desk" CONTRAIL_HOUR=18.5 CONTRAIL_WEATHER=2,48,14 CONTRAIL_SHOWN=contrail.sh
bun scripts/tell.ts 9104 link > /dev/null || failed=1
sleep 12
xcrun simctl io "$pad" screenshot "$pictures/pad-display.png" > /dev/null 2>&1
bun scripts/tell.ts 9104 turn across > /dev/null
sleep 4
xcrun simctl io "$pad" screenshot "$pictures/pad-display-across.png" > /dev/null 2>&1
bun scripts/conformance.ts receiver --port 9104 --site http://localhost:$relay --media http://127.0.0.1:$films/film.mp4 || failed=1

step 'everything that a Mac can cast to the iPad'
scripts/in-simulator.sh $app "$pad" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=9104 CONTRAIL_ROLE=display CONTRAIL_SITE=http://localhost:$relay "CONTRAIL_NAME=Front desk"
CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=9101 CONTRAIL_SITE=http://localhost:$relay "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/mac.log 2>&1 &
pids="$pids $!"
cat > build/picture.sh <<PICTURE
#!/bin/sh
xcrun simctl io "$pad" screenshot "$pictures/pad-cast-\$1.png"
PICTURE
bun scripts/cast.ts 9101 9104 http://127.0.0.1:$films -- build/picture.sh || failed=1

if [ -d "$root/apps/web/dist" ]; then
  step 'what the page that sends can cast to the iPad'
  bun scripts/web.ts 9104 http://127.0.0.1:$films "$PWD/build/media" -- build/picture.sh || failed=1
fi

tail -20 build/display.log
scripts/post-mortem.sh $pids
exit $failed
