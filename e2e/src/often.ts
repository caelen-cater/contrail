/**
 * A mirror over a poor network, many times and with other packets lost each time, where run.ts has it once.
 *
 *   LINK='loss: 0.02' ROUNDS=10 bun src/often.ts     three at once, ten times
 *
 * The logs of those that were bad stay in the folder `mirrors`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { startBrowser } from './browser.ts'
import { throughPoor } from './mirrors.ts'
import type { Poor } from './poor.ts'
import { World } from './world.ts'

const link = Object.fromEntries((process.env['LINK'] ?? 'loss: 0.02').split(',').map(part => part.split(':').map(word => word.trim())).map(([name, value]) => [name, Number(value)])) as Poor
const rounds = Number(process.env['ROUNDS'] ?? 10)
// What run.ts asks for.
const [least, still] = link.rate ? [0.6, 4000] : [0.8, 1500]

async function once(seed: number): Promise<boolean> {
  const world = new World()
  const browser = await startBrowser()
  let said: string
  let good = false
  try {
    const { given, frames, whole, longest } = await throughPoor({ world, relay: await world.relay(), browser }, { ...link, seed })
    good = frames > given * least && longest < still
    said = `${frames} of ${given} pictures, ${whole} of them whole, never more than ${longest} ms between two`
  } catch (error) {
    said = (error as Error).message.split('\n')[0]!
  }
  console.log(`${good ? 'good' : 'BAD '}  ${said} (seed ${seed})`)
  if (!good) {
    mkdirSync('mirrors', { recursive: true })
    writeFileSync(`mirrors/${seed}.log`, world.log('Cabin'))
  }
  await browser.close()
  await world.close(false)
  return good
}

console.log(link)
const results: boolean[] = []
for (let round = 0; round < rounds; round++) results.push(...(await Promise.all([1, 2, 3].map(() => once(1 + Math.floor(Math.random() * 2 ** 30))))))
const bad = results.filter(good => !good).length
console.log(`${results.length - bad} good, ${bad} bad`)
process.exit(bad ? 1 : 0)
