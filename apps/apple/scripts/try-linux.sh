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
mkdir -p build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=$relay HTTPS_PORT=off PUBLIC_HOST=http://localhost:$relay DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
bun scripts/media.ts serve "$PWD/build/media" $films > build/films.log 2>&1 &
pids="$pids $!"
display=$(scripts/linux-inside.sh "$1" $relay $films)
inside() { limactl shell --workdir / contrail "$@"; }
inside uname -srm

failed=0
CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=$mac CONTRAIL_SITE=http://localhost:$relay "$built/Debug/Contrail.app/Contents/MacOS/Contrail" > build/mac.log 2>&1 &
pids="$pids $!"
echo '== from the Mac app'
bun scripts/cast.ts $mac "$display" http://127.0.0.1:$films -- true || failed=1

if [ -d $built/Debug-iphonesimulator/Contrail.app ]; then
  echo '== from an iPhone'
  scripts/in-simulator.sh $built/Debug-iphonesimulator/Contrail.app "$(scripts/simulator.sh iOS 'iPhone 17')" CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=$phone CONTRAIL_PATTERN=wide CONTRAIL_SITE=http://localhost:$relay
  bun scripts/cast.ts $phone "$display" http://127.0.0.1:$films -- true || failed=1
  echo '== the two together'
  bun scripts/two.ts $mac $phone "$display" http://127.0.0.1:$films || failed=1
fi

if [ -d "$root/apps/web/dist" ]; then
  echo '== from the page that sends, in Chromium'
  bun scripts/web.ts "$display" http://127.0.0.1:$films "$PWD/build/media" -- true || failed=1
fi

# What it saw and heard of a mirror, and how late.
display=$(SOUND=1 scripts/linux-inside.sh "$1" $relay $films)
for sender in $mac $phone; do
  [ $sender = $mac ] || [ -d $built/Debug-iphonesimulator/Contrail.app ] || continue
  echo "== a mirror from $([ $sender = $mac ] && echo 'the Mac' || echo 'an iPhone')"
  { ONLY='let in|a mirror shows' bun scripts/cast.ts $sender "$display" http://127.0.0.1:$films -- true && sleep 15 && bun scripts/seen.ts contrail; } || failed=1
  bun scripts/tell.ts $sender leave > /dev/null || true
  sleep 3
done

[ $failed = 0 ] || inside tail -c 6000 /tmp/receiver.log
scripts/post-mortem.sh $pids
exit $failed
