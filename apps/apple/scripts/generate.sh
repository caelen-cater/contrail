#!/bin/sh
# Makes Contrail.xcodeproj. It needs XcodeGen (brew install xcodegen) and the core (core/build-bindings.sh apple).
set -eu
cd "$(dirname "$0")/.."
[ -d ../../core/contrail-ffi/generated/apple ] || { echo 'Run core/build-bindings.sh apple first.' >&2; exit 1; }
xcodegen generate --quiet
echo "$PWD/Contrail.xcodeproj"
