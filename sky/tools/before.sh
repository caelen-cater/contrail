#!/bin/bash
# Puts older skies beside the one of now and gives every shot a twin for each, so that one machine films and measures them all:
# old-cost-bay-good is the sky before the last work on its looks, 1efb5e0-cost-bay-good that of another commit in the list.
#   gh workflow run film.yml -f folder=sky -f build=sky/tools/before.sh -f shots=cost-bay-good,old-cost-bay-good
set -e
olds="old:37cb8ce30a19a24d701849ddc1097c622dc0e399
be20e50:be20e506d0c565081ea02061bd03ad6b300bad4f
e02f83d:e02f83d023107bf9134a363b47be723e4cb545ff
2ae6b5b:2ae6b5bb52c1e53cb27e3028e64772fbe253cf94
54ad614:54ad61431682d6b33e404ebdeb4a1abdbcfbbf25
5c9499e:5c9499e5bc5e1b294fbf54289cbeaeac73a037cc
1efb5e0:1efb5e0ba11d5dae3422068b928e61040c281667
6e9f360:6e9f360ffaeea84cfea75d6fa1a41e5f2949db03
4ff4a55:4ff4a55683f8ef5a050df596f44eed69e3839dff
8af58e6:8af58e698975cc0c02b049848539c072bacf3265
bd16345:bd16345889273bc49ccfb5de20a1ff29c6ecf74f
cd85d33:cd85d333bf0e369e0a1ff8be0d7af580fa6804dc"
for one in $olds; do
  name=${one%%:*} commit=${one#*:}
  git cat-file -e $commit 2>/dev/null || git fetch --depth 1 origin $commit
  mkdir -p sky/before/$name && git archive $commit sky/src sky/index.html sky/page.js | tar -x -C sky/before/$name --strip-components 1
  cp sky/shots.js sky/before/$name/ # the same views for all
done
node -e '
const fs = require("fs"), shots = JSON.parse(fs.readFileSync("sky/shots.json"))
fs.writeFileSync("sky/shots.json", JSON.stringify([...shots, ...fs.readdirSync("sky/before").flatMap(name => shots.map(s => ({ ...s, name: `${name}-${s.name}`, page: `before/${name}/${s.page}` })))]))'
