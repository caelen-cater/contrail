#!/bin/sh
# Prints the ID of a simulator of our own, made if it is not there yet, with the newest system that this Xcode has.
#
#   simulator.sh <iOS|tvOS> '<a kind of device, such as iPhone 17>'
set -eu
name="contrail $2"
known=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
found = [d["udid"] for some in json.load(sys.stdin)["devices"].values() for d in some if d["name"] == sys.argv[1]]
print(found[0] if found else "")' "$name")
[ -n "$known" ] && { echo "$known"; exit 0; }
system=$(xcrun simctl list runtimes available -j | python3 -c '
import json, sys
# There can be two of one version, and only one of them knows the newest device.
found = [r for r in json.load(sys.stdin)["runtimes"] if r["platform"] == sys.argv[1] and any(d["name"] == sys.argv[2] for d in r["supportedDeviceTypes"])]
print(max(found, key=lambda r: [int(n) for n in r["version"].split(".")])["identifier"])' "$1" "$2")
xcrun simctl create "$name" "$2" "$system"
