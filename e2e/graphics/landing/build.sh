#!/bin/bash
# Puts the two drafted skies beside shots.json, so that film.yml can serve this folder and draw the stills of the
# landing page's flight with them:
#   gh workflow run film.yml -f folder=e2e/graphics/landing -f build=e2e/graphics/landing/build.sh -f machine=ubuntu-24.04
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
rm -rf "$here/three" "$here/world"
cp -r "$here/../../../sky/drafts/three" "$here/three"
cp -r "$here/../../../sky/drafts/world" "$here/world"
