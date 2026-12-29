#!/bin/sh
# Looks for values that two threads touch without agreeing on it: everything is cast from one Mac app to another, both built with
# the Thread Sanitizer (build.sh ContrailMac generic/platform=macOS -enableThreadSanitizer YES). Fails when one is found in our code.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
app=build/derived/Build/Products/Debug/Contrail.app/Contents/MacOS/Contrail
otool -L "$app" "$(dirname "$app")"/*.dylib | grep -q clang_rt.tsan || { echo 'this app was built without the Thread Sanitizer'; exit 1; }
mkdir -p build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=8391 HTTPS_PORT=off PUBLIC_HOST=http://localhost:8391 DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" 8392 > build/films.log 2>&1 &
pids="$pids $!"
export CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_SITE=http://localhost:8391 TSAN_OPTIONS=halt_on_error=0:exitcode=0
CONTRAIL_PUPPET=9101 "$app" > build/threads-sender.log 2>&1 &
pids="$pids $!"
CONTRAIL_PUPPET=9100 CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 "$app" > build/threads-display.log 2>&1 &
pids="$pids $!"
failed=0
bun scripts/cast.ts 9101 9100 http://127.0.0.1:8392 -- true || failed=1
sleep 3
# Which of them name a line of ours, and how often.
cat build/threads-*.log | awk '/WARNING: ThreadSanitizer/ { on = 1; text = "" } on { text = text $0 "\n" } /^SUMMARY: ThreadSanitizer/ { print; on = 0 }' | sort | uniq -c | sort -rn | head -40
! grep -q '^SUMMARY: ThreadSanitizer.*Contrail[A-Za-z]*/' build/threads-*.log || { echo 'FAIL  values are shared without a lock'; failed=1; }
exit $failed
