#!/bin/sh
# Photographs the scenes of the app for iPhone and iPad (Phone/Gallery.swift) in a simulator.
#
#   gallery.sh <Contrail.app> <simulator> <name of the set> <hour> <light|dark> <size of the type> <upright|across> [scenes ...]
set -eu
app=$1 device=$2 set=$3 hour=$4 look=$5 size=$6 way=$7
shift 7
cd "$(dirname "$0")/.."
pictures=$PWD/build/pictures
mkdir -p "$pictures"
[ $# -gt 0 ] || set -- start home code code-typed code-wrong finding-code finding scan ready address approve number sending replace mirror mirror-held camera remote remote-theirs photo trouble trouble-code dropped settings displays name about
xcrun simctl bootstatus "$device" -b > /dev/null
xcrun simctl ui "$device" appearance "$look"
xcrun simctl ui "$device" content_size "$size"
xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 --cellularBars 4 --operatorName '' > /dev/null 2>&1 || true
scripts/in-simulator.sh "$app" "$device" CONTRAIL_FORGET=1 CONTRAIL_PUPPET=9103 CONTRAIL_HOUR="$hour" CONTRAIL_CLOCK=90 CONTRAIL_SHOWN=contrail.sh > /dev/null
bun scripts/tell.ts 9103 state > /dev/null
[ "$way" = across ] && bun scripts/tell.ts 9103 turn across > /dev/null
sleep 6
for scene in "$@"; do
  # An app that does not answer has ended, and will not for the scenes after this one either.
  bun scripts/tell.ts 9103 "scene $scene" > /dev/null || { echo "$set: no answer to $scene"; exit 1; }
  # The first keyboard of a simulator takes its time.
  case $scene in number) sleep "${KEYBOARD:-3}" ;; *) sleep 1.6 ;; esac
  xcrun simctl io "$device" screenshot "$pictures/$set-$scene.png" > /dev/null 2>&1
done
echo "$set: $# scenes"
