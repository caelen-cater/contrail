#!/bin/bash
# The sky needs no build. This one makes stock.js, for the comparison with @takram/three-clouds as it comes: it fetches the
# pinned libraries and bundles them. Needs node and npm only.
#   bash sky/drafts/three/build.sh
set -euo pipefail
cd "$(dirname "$0")"
[ -d node_modules/esbuild ] || npm install --no-package-lock --no-audit --no-fund --legacy-peer-deps
node_modules/.bin/esbuild src/stock/main.js --bundle --minify --format=esm --target=es2022 --legal-comments=eof --outfile=stock.js
node_modules/.bin/esbuild src/sky.js --bundle --minify --format=esm --target=es2022 --legal-comments=none --outfile=size.js
echo "the library: $(wc -c < stock.js) bytes, with gzip $(gzip -9 -c stock.js | wc -c)"
echo "the sky: $(wc -c < size.js) bytes, with gzip $(gzip -9 -c size.js | wc -c)"
rm size.js
