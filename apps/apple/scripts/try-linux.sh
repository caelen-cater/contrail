#!/bin/sh
# Casts everything to the receiver for Linux: from the Mac app, from the app for iPhone in a simulator and from the page that
# sends, and lets two of them share one film. The display is a Linux inside of this Mac (scripts/linux-inside.sh).
#
#   try-linux.sh <contrail-receiver, built on Ubuntu 24.04 for this processor>
#
# Needs the apps (build.sh ContrailMac, build.sh ContrailPhone, with ARCHS=x86_64 on an Intel Mac), films (media.ts) in build/media
# and the page (apps/web/dist).
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../.. built=build/derived/Build/Products
mac=9101 phone=9102 relay=8391 films=8392
receiver=$1
mkdir -p build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films.log 2>&1 &
pids="$pids $!"
phone_id=
if [ -d $built/Debug-iphonesimulator/Contrail.app ]; then
  # Its first start takes minutes of everything that this Mac has, and the next one does not. So that comes before the Linux.
  phone_id=$(scripts/simulator.sh iOS 'iPhone 17')
  xcrun simctl bootstatus "$phone_id" -b > /dev/null
  xcrun simctl shutdown "$phone_id"
fi
inside() { limactl shell --workdir / contrail "$@"; }
display=$(scripts/linux-inside.sh "$receiver" $relay $films)
inside uname -srm
failed=0

# What the display sees and hears of a mirror, and how late.
mirror() { # the port of the sender
  display=$(SOUND=1 scripts/linux-inside.sh "$receiver" $relay $films)
  { ONLY='let in|a mirror shows' bun scripts/cast.ts $1 "$display" http://127.0.0.1:$films -- true && sleep 15 && bun scripts/seen.ts contrail; } || failed=1
  bun scripts/tell.ts $1 leave > /dev/null || true
  # The next one writes another.
  [ $failed = 0 ] || inside tail -c 4000 /tmp/receiver.log
  display=$(scripts/linux-inside.sh "$receiver" $relay $films)
}

CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=$mac CONTRAIL_SITE=http://localhost:$relay "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/mac.log 2>&1 &
pids="$pids $!"
echo '== from the Mac app'
bun scripts/cast.ts $mac "$display" http://127.0.0.1:$films -- true || failed=1
mirror $mac

if [ -d "$root/apps/web/dist" ]; then
  echo '== from the page that sends, in Chromium'
  bun scripts/web.ts "$display" http://127.0.0.1:$films "$PWD/build/media" -- true || failed=1
fi

# Last, because a simulator, a browser and a Linux at once are more than some Macs have memory for.
if [ -n "$phone_id" ]; then
  echo '== from an iPhone'
  scripts/in-simulator.sh $built/Debug-iphonesimulator/Contrail.app "$phone_id" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=$phone CONTRAIL_PATTERN=wide CONTRAIL_SITE=http://localhost:$relay
  # A simulator that has just been started for the first time is busy with itself for minutes.
  for i in $(seq 20); do [ "$(sysctl -n vm.loadavg | awk '{ print int($2) }')" -lt 6 ] && break; sleep 15; done
  # Connections that break are tried from the Mac above, and from an iPhone to an Apple TV (try-tv.sh).
  ONLY='let in|MP4|paused|volume|stream|picture is|file of this|a mirror shows|it ends' bun scripts/cast.ts $phone "$display" http://127.0.0.1:$films -- true || failed=1
  echo '== the two together'
  bun scripts/two.ts $mac $phone "$display" http://127.0.0.1:$films || failed=1
  mirror $phone
fi

scripts/post-mortem.sh $pids
exit $failed
