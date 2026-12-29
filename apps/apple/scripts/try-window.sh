#!/bin/sh
# The page of the living sky in a window of its own, without an app around it (window/main.swift). It leaves a picture.
#
#   try-window.sh [seconds] [living|moving]
set -eu
cd "$(dirname "$0")/.."
mkdir -p build/window build/pictures
CONTRAIL_SKY=page SRCROOT=$PWD TARGET_BUILD_DIR=$PWD/build UNLOCALIZED_RESOURCES_FOLDER_PATH=window scripts/sky.sh
swiftc -D DEBUG -swift-version 6 -o build/window/window ContrailKit/Sources/ContrailSky/*.swift scripts/window/main.swift
how=${2:-moving}
build/window/window "$PWD/build/window/sky" "${1:-60}" "$how" "$PWD/build/pictures/window-$how-webkit.png" &
sleep $((${1:-60} - 5))
screencapture -x "build/pictures/window-$how.png" || true
wait
