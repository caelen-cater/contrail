#!/bin/sh
# Writes the licences of everything in the apps that others made. They have to go with every copy. Run it when the core or
# WebRTC changes.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
kit=$root/apps/apple/ContrailKit
version=$(sed -n 's/.*webrtc-xcframework", exact: "\([^"]*\)".*/\1/p' "$kit/Package.swift")
branch=m${version%%.*}_release
part() { printf '\n================================================================\n%s\nLicence: %s\nSource: %s\n\n' "$1" "$2" "$3"; }
{
  "$root/core/notices.sh" contrail-ffi aarch64-apple-ios
  part "WebRTC $version" "BSD-3-Clause, with a grant of patents" https://webrtc.org
  curl -fsS "https://raw.githubusercontent.com/webrtc-sdk/webrtc/$branch/LICENSE"
  echo
  curl -fsS "https://raw.githubusercontent.com/webrtc-sdk/webrtc/$branch/PATENTS"
  part "webrtc-xcframework $version" MIT https://github.com/livekit/webrtc-xcframework
  curl -fsS "https://raw.githubusercontent.com/livekit/webrtc-xcframework/$version/LICENSE"
  part "Mona Sans" OFL-1.1 https://github.com/github/mona-sans
  cat "$root/design/fonts/LICENSE-Mona-Sans.txt"
} > "$kit/Sources/ContrailLook/Resources/Licences.txt"
