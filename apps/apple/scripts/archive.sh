#!/bin/sh
# Makes an archive for TestFlight and the App Store, signed by the team in Signing.xcconfig. It opens in Xcode's Organizer,
# where "Distribute App" sends it.
#
#   apps/apple/scripts/archive.sh ContrailPhone|ContrailTV|ContrailMac [more for xcodebuild]
#
# CODE_SIGNING_ALLOWED=NO makes one that only shows that it can be made.
set -eu
cd "$(dirname "$0")/.."
scheme=$1
shift
case $scheme in
  ContrailPhone) platform=iOS ;;
  ContrailTV) platform=tvOS ;;
  ContrailMac) platform=macOS ;;
  *) echo 'ContrailPhone, ContrailTV or ContrailMac?' >&2; exit 1 ;;
esac
case " $* " in *CODE_SIGNING_ALLOWED=NO*) ;; *)
  grep -q '^DEVELOPMENT_TEAM *= *[A-Z0-9]' Signing.xcconfig || { echo 'Put your team into apps/apple/Signing.xcconfig first.' >&2; exit 1; } ;;
esac
if [ "$scheme" = ContrailTV ] && ! grep -q ContrailGL/build/engine Contrail.xcodeproj/project.pbxproj; then
  echo 'This one will show finished pictures only. For the living sky: bun ContrailGL/tools/make.mjs && scripts/generate.sh' >&2
fi
mkdir -p build
rm -rf "build/$scheme.xcarchive"
if ! xcodebuild archive -project Contrail.xcodeproj -scheme "$scheme" -destination "generic/platform=$platform" -archivePath "build/$scheme.xcarchive" \
  -derivedDataPath build/derived -allowProvisioningUpdates "$@" > build/archive.log 2>&1; then
  grep -E 'error:' build/archive.log | sort -u | head -40
  exit 1
fi
echo "$PWD/build/$scheme.xcarchive"
