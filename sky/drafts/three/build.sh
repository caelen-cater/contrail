#!/bin/bash
# Fetches the pinned libraries and writes built.js beside index.html. Needs node and npm only.
#   bash sky/drafts/three/build.sh
set -euo pipefail
cd "$(dirname "$0")"
[ -d node_modules/esbuild ] || npm install --no-package-lock --no-audit --no-fund --legacy-peer-deps
npx esbuild src/main.js --bundle --minify --format=esm --target=es2022 --legal-comments=eof --outfile=built.js --metafile=built.json
echo "bytes: $(wc -c < built.js), with gzip: $(gzip -9 -c built.js | wc -c)"
