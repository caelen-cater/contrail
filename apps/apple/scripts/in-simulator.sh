#!/bin/sh
# Starts the Apple TV app in a simulator for a test, with the environment that Staged.swift reads.
#
#   in-simulator.sh <Contrail.app> <simulator> [CONTRAIL_HOUR=18.5 ...]
set -eu
app=$1 device=$2
shift 2
xcrun simctl bootstatus "$device" -b >/dev/null
xcrun simctl terminate "$device" sh.contrail.app 2>/dev/null || true
xcrun simctl install "$device" "$app"
for setting in "$@"; do export "SIMCTL_CHILD_$setting"; done
xcrun simctl launch "$device" sh.contrail.app
