#!/bin/sh
# Makes Contrail.xcodeproj. It needs XcodeGen (brew install xcodegen) and the core (core/build-bindings.sh apple).
set -eu
cd "$(dirname "$0")/.."
[ -d ../../core/contrail-ffi/generated/apple ] || { echo 'Run core/build-bindings.sh apple first.' >&2; exit 1; }
grep -q '^DEVELOPMENT_TEAM *= *[A-Z0-9]' Signing.xcconfig && CONTRAIL_SIGNED=YES || CONTRAIL_SIGNED=NO
# The living sky on Apple TV: bun ContrailGL/tools/make.mjs, which needs glslang and spirv-cross.
[ -f ContrailGL/build/engine/display.js ] && CONTRAIL_ENGINE=YES || CONTRAIL_ENGINE=NO
export CONTRAIL_SIGNED CONTRAIL_ENGINE
xcodegen generate --quiet
echo "$PWD/Contrail.xcodeproj"
