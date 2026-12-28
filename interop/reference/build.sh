#!/usr/bin/env bash
# Builds `cast_receiver`, the small Cast device that Open Screen has for trying senders
# with, and puts it into a folder. It takes a live screen and nothing else: it has no
# player for links.
#
#   interop/reference/build.sh <folder>
#
# Needs git, python3, ninja, and on Ubuntu 24.04 these packages:
#   libavcodec-dev libavformat-dev libavutil-dev libsdl2-dev libswresample-dev libswscale-dev
# It fetches about 3 GB and takes 20 minutes to an hour. Nothing of it is part of Contrail.
set -euo pipefail

revision=dd93959109fdb354d6dc247a5a3fe988344c5fb6
out=$(mkdir -p "$1" && cd "$1" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/openscreen.XXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"

git clone -q --depth 1 https://chromium.googlesource.com/chromium/tools/depot_tools.git
export PATH="$PWD/depot_tools:$PATH" DEPOT_TOOLS_METRICS=0 GCLIENT_SUPPRESS_GIT_VERSION_WARNING=1
cat > .gclient <<'CONFIG'
solutions = [{
  "name": "openscreen",
  "url": "https://chromium.googlesource.com/openscreen.git",
  "managed": False,
  "custom_deps": { "openscreen/third_party/instrumented_libs": None },
  "custom_vars": { "checkout_clang_coverage_tools": False, "checkout_instrumented_libraries": False },
}]
CONFIG
gclient sync --revision "openscreen@$revision" --no-history --shallow --nohooks

cd openscreen
buildtools/linux64/gn gen out/r --args='
  is_debug=false symbol_level=0 is_component_build=false treat_warnings_as_errors=false
  enable_rust=false use_sysroot=false have_ffmpeg=true have_libsdl2=true'
ninja -C out/r ${JOBS:+-j "$JOBS"} cast_receiver
cp out/r/cast_receiver "$out/"
cp LICENSE "$out/LICENSE-openscreen.txt"
echo "$revision" > "$out/revision.txt"
