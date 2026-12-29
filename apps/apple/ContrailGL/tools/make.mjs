// Makes all that the engine needs without a browser: its programs in Metal's language, the script, and the land.
//
//   bun apps/apple/ContrailGL/tools/make.mjs [<folder>]
//
// <folder>/engine is for an app, as it is. <folder>/metal is for Metal's compiler, and <folder>/try for gl-try.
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
const into = process.argv[2] ?? new URL('../build', import.meta.url).pathname, STEPS = ['least', 'low', 'good'], SEEDS = [[11, 'engine'], [7, 'try']], SIDE = 512
for (const [, folder] of SEEDS) mkdirSync(join(into, folder), { recursive: true })
const from = performance.now(), told = words => console.log(`${((performance.now() - from) / 1000).toFixed(1)} s: ${words}`)

/** A land takes five seconds, and without a compiler for JavaScript, as on Apple TV, more than a minute. So it comes ready made. */
function landOf(seed, folder) {
  const name = `${VERSION} ${seed} ${SIDE}`, [note, bytes, made] = [join(folder, 'land.json'), join(folder, 'land.bin'), `land-${seed}`].map(file => join(into, file))
  if (![note, bytes, made].every(existsSync) || readFileSync(made, 'utf8') !== name) { const land = pressed(prepared(seed, SIDE)); writeFileSync(note, land.note); writeFileSync(bytes, Buffer.concat(land.pieces)); writeFileSync(made, name); told(`the land of seed ${seed}`) }
  const all = readFileSync(bytes); return opened(readFileSync(note, 'utf8'), all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength))
}

// What the display draws beside the sky: the frosted glass, and the first look at how fast the card is.
const beside = async ({ canvas }) => { const gl = canvas.context, glass = makeGlass(gl); glass.draw([{ x: 0, y: 0, width: 9, height: 9 }], 9); await sample(gl) }
const found = []; for (const [seed, folder] of SEEDS) found.push(...await collect({ engine, land: landOf(seed, folder), seed, steps: STEPS, more: beside }))
const programs = [...new Map([...EXTRA, ...found].map(one => [`${one.vertex}\0${one.fragment}`, one])).values()]
told(`${programs.length} programs`)
told(JSON.stringify(translate(programs, into)))
for (const [script, folder] of [['display', 'engine'], ['try', 'try']]) await bundle(new URL(`../js/${script}.js`, import.meta.url).pathname, join(into, folder, `${script}.js`))
told('the script')
process.exit(0)
