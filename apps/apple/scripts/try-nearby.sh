#!/bin/sh
# A display without a site: its code works only for somebody who finds it on the network and goes straight there. Two Mac apps
# do that on one machine.
#
#   try-nearby.sh <Contrail.app/Contents/MacOS/Contrail> <films>
#
# Some rented machines carry no Bonjour at all: there not even the system's own tool finds what it has announced itself.
# Then this says so and tries nothing.
set -eu
cd "$(dirname "$0")/.."
app=$1 films=$2
pids=
trap 'kill $pids 2>/dev/null || true' EXIT
dns-sd -R 'a test of the network' _contrail-test._tcp local 9 > /dev/null 2>&1 &
pids="$pids $!"
script -q build/found.txt dns-sd -B _contrail-test._tcp local > /dev/null 2>&1 &
pids="$pids $!"
sleep 8
if ! grep -q 'a test of the network' build/found.txt; then
  echo 'SKIPPED  a display without a site: this machine carries no Bonjour'
  exit 0
fi
CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_SITE= CONTRAIL_PUPPET=9105 CONTRAIL_ROLE=display CONTRAIL_WINDOW=1 CONTRAIL_NAME=Kitchen "$app" > build/kitchen.log 2>&1 &
pids="$pids $!"
CONTRAIL_FORGET=1 CONTRAIL_CLOCK=90 CONTRAIL_PUPPET=9106 "$app" > build/guest.log 2>&1 &
pids="$pids $!"
script -q build/services.txt dns-sd -B _contrail._tcp local > /dev/null 2>&1 &
pids="$pids $!"
result=0
bun scripts/nearby.ts 9106 9105 "$films" || result=1
[ $result = 0 ] || { echo 'what the system itself finds:'; cat build/services.txt; }
exit $result
