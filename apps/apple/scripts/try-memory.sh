#!/bin/sh
# Measures what the extension that sends the screen of an iPhone takes, in a program of its own on this Mac, with the Mac app as
# the display (scripts/memory.ts). Needs the Mac app (build.sh ContrailMac).
set -eu
cd "$(dirname "$0")/.."
root=$PWD/../..
swift build --package-path ContrailKit --product contrail-probe > build/probe.log 2>&1 || { tail -20 build/probe.log; exit 1; }
probe=$(swift build --package-path ContrailKit --show-bin-path)/contrail-probe
mkdir -p build/relay
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
HTTP_PORT=8391 HTTPS_PORT=off PUBLIC_HOST=http://localhost:8391 DATA_DIR=$PWD/build/relay bun "$root/relay/bun/src/main.ts" > build/relay.log 2>&1 &
pids="$pids $!"
CONTRAIL_FORGET=1 CONTRAIL_SKY=pictures CONTRAIL_SITE=http://localhost:8391 CONTRAIL_PUPPET=9100 CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 \
  build/derived/Build/Products/Debug/Contrail.app/Contents/MacOS/Contrail > build/display.log 2>&1 &
pids="$pids $!"
bun scripts/memory.ts "$probe" 9100
