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
CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PUPPET=$display CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 CONTRAIL_NAME="Meeting room" "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/display.log 2>&1 &
pids="$pids $!"

phone=$(scripts/simulator.sh iOS 'iPhone 17')
failed=0
# The sky stands still (CONTRAIL_CLOCK) wherever it is not looked at: a simulator draws it without a graphics card.
step() { echo "== $1  $(date -u +%H:%M:%S)"; }

step 'the conformance suite against the app as a sender'
scripts/in-simulator.sh $app "$phone" CONTRAIL_FORGET=1 CONTRAIL_PUPPET=$sender CONTRAIL_PATTERN=1 CONTRAIL_SITE=http://localhost:$relay
bun scripts/conformance.ts sender --port $sender --file http://127.0.0.1:$films/film.mp4 || failed=1

step 'everything that it can cast, to the Mac app as a display'
scripts/in-simulator.sh $app "$phone" CONTRAIL_FORGET=1 CONTRAIL_PUPPET=$sender CONTRAIL_PATTERN=1 CONTRAIL_SITE=http://localhost:$relay
cat > build/picture.sh <<PICTURE
#!/bin/sh
xcrun simctl io "$phone" screenshot "$pictures/cast-\$1.png"
PICTURE
chmod +x build/picture.sh
bun scripts/cast.ts $sender $display http://127.0.0.1:$films -- build/picture.sh || failed=1

step 'a display without a site'
scripts/try-nearby.sh "$built/Debug/Contrail.app/Contents/MacOS/Contrail" http://127.0.0.1:$films || failed=1

step 'what a finger does'
rm -rf build/touch.xcresult build/touch
xcodebuild test -project Contrail.xcodeproj -scheme ContrailPhone -destination "id=$phone" -derivedDataPath build/derived -skip-testing:ContrailPhoneTests/Turn \
  -resultBundlePath build/touch.xcresult ARCHS="${ARCHS:-arm64}" CODE_SIGN_IDENTITY=- > build/touch.log 2>&1 || failed=1
grep -E "Test Case.*(passed|failed)|error:" build/touch.log | sort -u | cut -c1-600 | head -40
xcrun xcresulttool export attachments --path build/touch.xcresult --output-path build/touch > /dev/null 2>&1 || true
bun scripts/attachments.ts build/touch "$pictures" touch || true

# The home screen of a display at some hours and in some weathers.
home() { # the device, its picture's name, and how to start
  device=$1 name=$2
  shift 2
  scripts/in-simulator.sh $app "$device" CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_PUPPET=9104 CONTRAIL_ROLE=display CONTRAIL_SITE=http://localhost:$relay CONTRAIL_PLACE=52.37,4.9,Amsterdam "CONTRAIL_NAME=Front desk on the second floor" CONTRAIL_SHOWN=contrail.sh "$@" > /dev/null
  bun scripts/tell.ts 9104 link > /dev/null || failed=1
  # Until the two buttons that a touch brings out have gone again.
  sleep 9
  xcrun simctl io "$device" screenshot "$pictures/$name.png" > /dev/null 2>&1
}

step 'pictures'
home "$phone" phone-home-day CONTRAIL_HOUR=13 CONTRAIL_WEATHER=2,48,14
home "$phone" phone-home-night CONTRAIL_HOUR=22 CONTRAIL_WEATHER=0,5,9
scripts/gallery.sh $app "$phone" phone 13 light large upright || failed=1
scripts/gallery.sh $app "$phone" phone-dark 18.5 dark large upright || failed=1
scripts/gallery.sh $app "$phone" phone-night 23 dark large upright start code-typed ready || failed=1
scripts/gallery.sh $app "$phone" phone-huge 13 light accessibility-large upright start home code-typed ready number mirror remote settings trouble || failed=1
scripts/gallery.sh $app "$phone" phone-across 13 light large across start home code-typed which scan ready number mirror remote camera photo settings || failed=1
xcrun simctl shutdown "$phone"

small=$(scripts/simulator.sh iOS 'iPhone SE (3rd generation)')
scripts/gallery.sh $app "$small" small 13 light large upright start home code-typed scan ready address approve number mirror remote photo settings trouble || failed=1
xcrun simctl shutdown "$small"

# Between the smallest and the largest, where the keyboard leaves just enough.
middle=$(scripts/simulator.sh iOS 'iPhone 16e')
scripts/gallery.sh $app "$middle" middle 13 light large upright start number || failed=1
xcrun simctl shutdown "$middle"

step 'an iPad'
pad=$(scripts/simulator.sh iOS 'iPad Air 11-inch (M4)')
scripts/gallery.sh $app "$pad" pad 13 light large upright || failed=1
turn() {
  xcodebuild test -project Contrail.xcodeproj -scheme ContrailPhone -destination "id=$pad" -derivedDataPath build/derived -only-testing:"ContrailPhoneTests/Turn/test$1" \
    ARCHS="${ARCHS:-arm64}" CODE_SIGN_IDENTITY=- > build/turn.log 2>&1 || { tail -20 build/turn.log; failed=1; }
}
turn Across
scripts/gallery.sh $app "$pad" pad-across 18.5 light large upright start home code-typed finding-code which scan ready approve number mirror camera remote photo settings || failed=1
scripts/gallery.sh $app "$pad" pad-dark 23 dark large upright start home code ready remote settings || failed=1

step 'an iPad as a display'
homes() {
  home "$pad" "pad-home-day$1" CONTRAIL_HOUR=13 CONTRAIL_WEATHER=2,48,14
  home "$pad" "pad-home-sunset$1" CONTRAIL_HOUR=18.7 CONTRAIL_WEATHER=1,20,17
  home "$pad" "pad-home-snow$1" CONTRAIL_HOUR=10 CONTRAIL_WEATHER=73,100,-2 CONTRAIL_CARD=wide CONTRAIL_DETAIL=detailed
  home "$pad" "pad-home-above$1" CONTRAIL_HOUR=23 CONTRAIL_WEATHER=2,40,9 CONTRAIL_VIEW=above
}
homes -across

step 'the conformance suite against the iPad as a display'
scripts/in-simulator.sh $app "$pad" CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_PUPPET=9104 CONTRAIL_ROLE=display CONTRAIL_PANEL=1 CONTRAIL_SITE=http://localhost:$relay "CONTRAIL_NAME=Front desk" CONTRAIL_HOUR=18.5 CONTRAIL_SHOWN=contrail.sh
bun scripts/tell.ts 9104 link > /dev/null || failed=1
sleep 6
xcrun simctl io "$pad" screenshot "$pictures/pad-display-settings.png" > /dev/null 2>&1
xcrun simctl ui "$pad" content_size large
scripts/in-simulator.sh $app "$pad" CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_PUPPET=9104 CONTRAIL_ROLE=display CONTRAIL_SITE=http://localhost:$relay "CONTRAIL_NAME=Front desk" CONTRAIL_HOUR=18.5 CONTRAIL_WEATHER=2,48,14 CONTRAIL_SHOWN=contrail.sh
bun scripts/tell.ts 9104 link > /dev/null || failed=1
xcrun simctl io "$pad" screenshot "$pictures/pad-display-touched.png" > /dev/null 2>&1
sleep 12
xcrun simctl io "$pad" screenshot "$pictures/pad-display-across.png" > /dev/null 2>&1
bun scripts/conformance.ts receiver --port 9104 --site http://localhost:$relay --media http://127.0.0.1:$films/film.mp4 || failed=1

step 'everything that a Mac can cast to the iPad'
turn Upright
homes -upright
scripts/in-simulator.sh $app "$pad" CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_PUPPET=9104 CONTRAIL_ROLE=display CONTRAIL_SITE=http://localhost:$relay "CONTRAIL_NAME=Front desk"
CONTRAIL_FORGET=1 CONTRAIL_PUPPET=9101 CONTRAIL_SITE=http://localhost:$relay "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/mac.log 2>&1 &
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
