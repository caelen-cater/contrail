/** Runs the tests of the desktop app, one after the other, each with a relay of its own. */
import { join } from 'node:path'
import { type MediaServer, serveMedia } from './media.ts'
import { NotHere, NotRun, type Relay, World } from './world.ts'

export interface Stage {
  world: World
  relay: Relay
  media: MediaServer
}

/** What a test returns is said after its name. */
export type Tests = Record<string, (stage: Stage) => Promise<string | void>>

export function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export const near = (value: number | null | undefined, wanted: number, by: number) => value != null && Math.abs(value - wanted) <= by

/** How late a picture may be. Whoever measures on a slow machine says so. */
export const LATENCY_LIMIT = Number(process.env['LATENCY_LIMIT'] ?? 100)
export const GUESTS = '[policy]\napproval = "open"\n'

/** The word after the program's name picks the tests with that word in their name. */
export async function run(tests: Tests): Promise<never> {
  const wanted = process.argv[2]?.toLowerCase()
  const chosen = Object.entries(tests).filter(([name]) => !wanted || name.toLowerCase().includes(wanted))
  if (!chosen.length) throw new Error(`No test has "${wanted}" in its name`)
  const shared = new World()
  const media = await serveMedia(join(shared.folder, 'media'))
  let failures = 0
  let skipped = 0
  for (const [name, test] of chosen) {
    const world = new World()
    const started = performance.now()
    let failed = false
    try {
      const note = await test({ world, relay: await world.relay(), media })
      console.log(`ok    ${name} (${Math.round(performance.now() - started)} ms)${note ? `\n      ${note}` : ''}`)
    } catch (error) {
      // On GitHub a program that is missing is a mistake of ours, unless this system cannot have it.
      if (error instanceof NotHere || (error instanceof NotRun && !process.env['CI'])) {
        skipped++
        console.log(`skip  ${name}: ${error.message}`)
      } else {
        failed = true
        failures++
        console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : error}\n${world.logs(40)}`)
        // The whole of them, where the pictures go.
        if (process.env['SHOTS']) world.keepLogs(join(process.env['SHOTS'], `logs of ${name.replaceAll(/[^\w ]/g, '')}`))
      }
    }
    await world.close(failed || Boolean(process.env['KEEP']))
  }
  media.close()
  await shared.close(false)
  console.log(failures ? `${failures} of ${chosen.length} failed` : `${chosen.length - skipped} passed${skipped ? `, ${skipped} not run` : ''}`)
  process.exit(failures ? 1 : 0)
}
