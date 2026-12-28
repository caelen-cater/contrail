#!/bin/sh
# Builds an app without an account of Apple's, and says only what matters.
#
#   apps/apple/scripts/build.sh ContrailTV 'generic/platform=tvOS Simulator' [more for xcodebuild]
set -eu
cd "$(dirname "$0")/.."
scheme=$1 destination=$2
shift 2
mkdir -p build
if ! xcodebuild build -project Contrail.xcodeproj -scheme "$scheme" -destination "$destination" -derivedDataPath build/derived \
  ARCHS="${ARCHS:-arm64}" CODE_SIGN_IDENTITY=- -IDEBuildingContinueBuildingAfterErrors=YES "$@" > build/build.log 2>&1; then
  grep -E 'error:' build/build.log | grep -vE 'no such file|Clang dependency scanning' | sort -u | head -90
  exit 1
fi
grep -E 'warning:' build/build.log | grep -v SourcePackages | sort -u | head -40 || true
echo "$scheme is built"
