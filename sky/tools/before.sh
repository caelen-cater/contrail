#!/bin/bash
# Puts an older sky beside the one of now and gives every shot a twin called old-*, so that one machine films and measures both.
# Every cost-* has parts too: -no-world, -no-clouds, -no-flights.
#   gh workflow run film.yml -f folder=sky -f build=sky/tools/before.sh -f shots=cost-bay-good,old-cost-bay-good
set -e
old=37cb8ce30a19a24d701849ddc1097c622dc0e399 # the sky as it was before the last work on its looks
git fetch --depth 1 origin $old
mkdir -p sky/before && git archive $old sky/src sky/index.html sky/page.js | tar -x -C sky/before --strip-components 1
cp sky/shots.js sky/before/ # the same views for both
node -e '
const fs = require("fs"), shots = JSON.parse(fs.readFileSync("sky/shots.json")), known = new Set(shots.map(s => s.name))
const parts = shots.filter(s => s.name.includes("cost-") && !s.page.includes("without=")).flatMap(s => ["world", "clouds", "flights"].map(part => ({ ...s, name: `${s.name}-no-${part}`, page: `${s.page}&without=${part}` }))).filter(s => !known.has(s.name))
const all = [...shots, ...parts]
fs.writeFileSync("sky/shots.json", JSON.stringify([...all, ...all.map(s => ({ ...s, name: `old-${s.name}`, page: `before/${s.page}` }))]))'
