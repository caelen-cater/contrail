// Makes all that the engine needs without a browser: its programs in Metal's language, the script, and the land.
//
//   bun apps/apple/ContrailGL/tools/make.mjs <folder> [steps]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundle } from './bundle.mjs'
import { collect } from './collect.mjs'
import { translate } from './translate.mjs'
import { sample } from '../../../android/shared/src/main/assets/sky/sample.js'
import { makeGlass } from '../../../receiver-linux/ui/screens/sky/scene/glass.js'
import * as engine from '../js/sky.js'
import { EXTRA } from '../js/try.js'
import { opened, pressed } from '../../../../sky/src/world/make/keep.js'
import { VERSION } from '../../../../sky/src/world/make/make.js'
import { prepared } from '../../../../sky/src/world/make/worker.js'

/** The display stands in the land of seed 11 (scene/live.js), and the views that the sky is judged by are in that of seed 7. */
const into = process.argv[2], steps = (process.argv[3] ?? 'least,low,good').split(','), SEEDS = [11, 7], SIDE = 512
mkdirSync(into, { recursive: true })
const from = performance.now(), told = words => console.log(`${((performance.now() - from) / 1000).toFixed(1)} s: ${words}`)

/** A land takes five seconds, and without a compiler for JavaScript, as on Apple TV, more than a minute. So it comes ready made. */
function landOf(seed) {
  const name = `${VERSION} ${seed} ${SIDE}`, [note, bytes, made] = ['json', 'bin', 'name'].map(end => join(into, `land-${seed}.${end}`))
  if (![note, bytes, made].every(existsSync) || readFileSync(made, 'utf8') !== name) { const land = pressed(prepared(seed, SIDE)); writeFileSync(note, land.note); writeFileSync(bytes, Buffer.concat(land.pieces)); writeFileSync(made, name); told(`the land of seed ${seed}`) }
  const all = readFileSync(bytes); return opened(readFileSync(note, 'utf8'), all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength))
}

// What the display draws beside the sky: the frosted glass, and the first look at how fast the card is.
const beside = async ({ canvas }) => { const gl = canvas.context, glass = makeGlass(gl); glass.draw([{ x: 0, y: 0, width: 9, height: 9 }], 9); await sample(gl) }
const found = []; for (const seed of SEEDS) found.push(...await collect({ engine, land: landOf(seed), seed, steps, more: beside }))
const programs = [...new Map([...EXTRA, ...found].map(one => [`${one.vertex}\0${one.fragment}`, one])).values()]
told(`${programs.length} programs`)
told(JSON.stringify(translate(programs, into)))
for (const script of ['try', 'display']) await bundle(new URL(`../js/${script}.js`, import.meta.url).pathname, join(into, `${script}.js`))
told('the script')
process.exit(0)
