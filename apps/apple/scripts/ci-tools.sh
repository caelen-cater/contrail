#!/bin/sh
# What a machine of GitHub's lacks: XcodeGen, which Homebrew builds from its source on Intel for ten minutes, and the compiler
# for Metal, which Xcode fetches when it is first wanted.
set -eu
version=2.49.1 folder=${RUNNER_TEMP:-/tmp}/tools
mkdir -p "$folder"
if curl -fsSL --retry 3 -o "$folder/xcodegen.zip" "https://github.com/yonaskolb/XcodeGen/releases/download/$version/xcodegen.zip" && unzip -oq "$folder/xcodegen.zip" -d "$folder" && "$folder/xcodegen/bin/xcodegen" --version; then
  echo "$folder/xcodegen/bin" >> "$GITHUB_PATH"
else
  brew install --quiet xcodegen
fi
xcrun metal --version > /dev/null 2>&1 || xcodebuild -downloadComponent MetalToolchain
