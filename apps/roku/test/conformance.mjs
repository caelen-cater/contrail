// The conformance suite as a sender against the channel's protocol code (client mode, receiver role), with
// everything that a Roku can do:
//
//   node test/conformance.mjs [--slow] [--only <pattern>]
//
// What is a stand-in here: the arithmetic of the curves and of ChaCha20 (@noble), because a key exchange takes
// the interpreter a third of a second, and the suite makes hundreds of them against the clock. The BrightScript
// arithmetic is what `vectors` checks, and what channel.test.mjs runs with. The sockets, the fetching and the
// player are stand-ins too: see receiver.mjs.
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { root } from './host.mjs'

const NOT_ON_A_ROKU = [
  [/^receiver\.(rtc|file)\./, 'a Roku has no WebRTC'],
  [/^receiver\.approval\.(number|three-wrong-numbers)$/, 'a Roku has a remote, so it never shows a number'],
]

const suite = join(root, '../../spec/conformance/src/main.ts')
const mode = ['client', '--role', 'receiver']
const slow = process.argv.includes('--slow')
const at = process.argv.indexOf('--only')
let ids = []
if (at > 0) ids = [process.argv[at + 1]]
else {
  const list = spawnSync('bun', [suite, ...mode, '--list'], { encoding: 'utf8' }).stdout
  ids = [...list.matchAll(/^receiver\.\S+/gm)].map(([id]) => id)
  if (ids.length < 60) throw new Error(`The suite lists only ${ids.length} tests`)
  for (const [pattern, why] of NOT_ON_A_ROKU) {
    console.log(`Left out, ${why}: ${ids.filter((id) => pattern.test(id)).join(', ')}`)
    ids = ids.filter((id) => !pattern.test(id))
  }
}
const run = spawn('bun', [suite, ...mode, '--lanes', process.env.LANES ?? '3', '--only', ids.join(','), ...(slow ? ['--slow'] : []), '--', process.execPath, join(root, 'test/driver.mjs'), '--fast'], { stdio: 'inherit' })
run.on('close', (code) => process.exit(code ?? 1))
