#!/bin/sh
# Paints the sky of the Apple apps on a machine without Metal: the shader is compiled as C++, and the numbers for it come
# from the same Swift. It needs Clang (Swift brings one), Node, ffmpeg and a contrail-probe.
#
#   apps/apple/scripts/sky-preview/preview.sh <contrail-probe> <picture.png> [hour=18.5] [code=2] [cloud=48] [place=41.88,-87.63] [t=90] [size=960x540]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
sky=$here/../../ContrailKit/Sources/ContrailSky/Resources
probe=$1 picture=$2
shift 2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# C++ takes 1.0 for a double, and does not know Metal's attributes.
sed -E 's/([0-9]\.[0-9]+)([^0-9f])/\1f\2/g; s/\[\[[^]]*(\([0-9a-z]*\))?\]\]//g; s/<metal_stdlib>/"metal_stdlib"/' "$sky/Sky.metal" | grep -v 'using namespace metal' > "$work/sky.inc"
cached=${SKY_PREVIEW:-$work/preview}
if [ ! -x "$cached" ] || [ "$sky/Sky.metal" -nt "$cached" ] || [ "$here/preview.cpp" -nt "$cached" ] || [ "$here/metal_stdlib" -nt "$cached" ]; then
  ${CLANGXX:-clang++} -std=c++17 -O2 -ffast-math -w -pthread -I "$work" -I "$here" "$here/preview.cpp" -o "$cached"
fi
ffmpeg -loglevel error -y -i "$sky/moon.jpg" -pix_fmt rgba -f rawvideo "$work/moon.rgba"
"$probe" sky "$work/frame" "$work/moon.rgba" "$@"
"$cached" "$work/frame" "$work/out.ppm"
ffmpeg -loglevel error -y -i "$work/out.ppm" "$picture"
