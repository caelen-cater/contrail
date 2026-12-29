#!/bin/sh
# Looks at what holds up a mirror from one Mac app to another on this Mac: how many pictures each part of the way has seen, and what
# the two were doing meanwhile.
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
app=build/derived/Build/Products/Debug/Contrail.app/Contents/MacOS/Contrail
mkdir -p build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=8391 HTTPS_PORT=off PUBLIC_HOST=http://localhost:8391 DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" 8392 > build/films.log 2>&1 &
pids="$pids $!"
export CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_SITE=http://localhost:8391
CONTRAIL_PUPPET=9101 "$app" > build/sender.log 2>&1 &
sender=$!
CONTRAIL_PUPPET=9100 CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 "$app" > build/display.log 2>&1 &
display=$!
pids="$pids $sender $display"
ONLY='let in|a mirror shows|its sound' bun scripts/cast.ts 9101 9100 http://127.0.0.1:8392 -- true
ps -M -o pid,pri,%cpu,stat -p $sender | sort -k5 -rn | head -12
top -l 2 -s 3 -o cpu -n 12 -stats pid,command,cpu,th,state | tail -13
for one in $sender $display; do
  echo "== $one"
  sample $one 4 -file build/sample.txt > /dev/null 2>&1
  # The main thread's calls, and those of every thread that were caught most often.
  sed -n '/com.apple.main-thread/,/^    [0-9]* Thread_/p' build/sample.txt | cut -c1-150 | head -70
  sed -n '/Sort by top of stack/,$p' build/sample.txt | head -24
done
bun scripts/tell.ts 9101 pause > /dev/null; bun scripts/tell.ts 9101 resume > /dev/null
