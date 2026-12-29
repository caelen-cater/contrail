#!/bin/bash
# Puts the living sky and the score of the landing page's flight beside shots.json, so that film.yml can serve this
# folder, draw the stills of the flight at exactly its cameras, and film the flight itself:
#   gh workflow run film.yml -f folder=e2e/graphics/landing -f build=e2e/graphics/landing/build.sh -f machine=macos-15
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
rm -rf "$here/sky" "$here/three" "$here/world"
mkdir -p "$here/sky"
cp -r "$here/../../../sky/src" "$here/sky/src"
cp "$here/../../../site/src/way.js" "$here/../../../site/src/flight.json" "$here/"
