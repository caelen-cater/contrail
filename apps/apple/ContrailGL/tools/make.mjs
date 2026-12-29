// Makes all that the engine needs without a browser: its programs in Metal's language, the script, and the land of seed 7.
//
//   bun apps/apple/ContrailGL/tools/make.mjs <folder> [steps]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundle } from './bundle.mjs'
import { collect } from './collect.mjs'
import { translate } from './translate.mjs'
import * as engine from '../js/sky.js'
import { EXTRA } from '../js/try.js'
import { opened, pressed } from '../../../../sky/src/world/make/keep.js'
import { VERSION } from '../../../../sky/src/world/make/make.js'
import { prepared } from '../../../../sky/src/world/make/worker.js'

const into = process.argv[2], steps = (process.argv[3] ?? 'least,low,good').split(','), SEED = 7, SIDE = 512
mkdirSync(into, { recursive: true })
const from = performance.now(), told = words => console.log(`${((performance.now() - from) / 1000).toFixed(1)} s: ${words}`)

// The land takes a processor with everything at its service five seconds, and one without a compiler for JavaScript more than a minute.
const name = `${VERSION} ${SEED} ${SIDE}`, paths = ['land.json', 'land.bin', 'land.name'].map(file => join(into, file))
if (!paths.every(existsSync) || readFileSync(paths[2], 'utf8') !== name) { const { note, pieces } = pressed(prepared(SEED, SIDE)); writeFileSync(paths[0], note); writeFileSync(paths[1], Buffer.concat(pieces)); writeFileSync(paths[2], name); told('the land') }
const bytes = readFileSync(paths[1]), land = opened(readFileSync(paths[0], 'utf8'), bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))

const programs = [...new Map([...EXTRA, ...await collect({ engine, land, steps })].map(one => [`${one.vertex}\0${one.fragment}`, one])).values()]
told(`${programs.length} programs`)
told(JSON.stringify(translate(programs, into)))
for (const script of ['try']) await bundle(new URL(`../js/${script}.js`, import.meta.url).pathname, join(into, `${script}.js`))
told('the script')
process.exit(0)
