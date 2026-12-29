/**
 * What the receiver for Linux decoded last of a mirror: whether the pictures are whole, how old they were, and whether the tone of
 * the test could be heard. The two clocks are compared first.
 *
 *   bun apps/apple/scripts/seen.ts <the name of the Linux inside of this Mac>
 */
import { spawn } from 'bun'
import { latency, measure, readFrames } from '../../../e2e/src/frames.ts'
import { pitch } from '../../../e2e/src/sound.ts'
import { lines } from '../../../e2e/src/world.ts'

const inside = ['limactl', 'shell', '--workdir', '/', process.argv[2]!]
/** By how many milliseconds the clock over there is ahead of ours, and how sure that is. */
async function compare(): Promise<{ ahead: number; took: number }> {
  const clock = spawn([...inside, 'bash', '-c', 'while read -r _; do echo "$EPOCHREALTIME"; done'], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const said = lines(clock.stdout), answers: { took: number; ahead: number }[] = []
  for (let turn = 0; turn < 40; turn++) {
    const asked = performance.timeOrigin + performance.now()
    clock.stdin.write('\n')
    clock.stdin.flush()
    const now = Number((await said.next()).value) * 1000, took = performance.timeOrigin + performance.now() - asked
    answers.push({ took, ahead: now - asked - took / 2 })
  }
  clock.kill()
  return answers.sort((a, b) => a.took - b.took)[0]!
}

const { ahead, took } = await compare()
const last = async (file: string, bytes: number) => new Uint8Array(await new Response(spawn([...inside, 'tail', '-c', String(bytes), file], { stderr: 'inherit' }).stdout).arrayBuffer())
const pictures = Buffer.from(await last('/tmp/frames', 60_000_000)), at = pictures.indexOf('{"')
const kept = `${process.env['TMPDIR'] ?? '/tmp'}/contrail-frames`
await Bun.write(kept, pictures.subarray(at))
const frames = readFrames(kept), seen = measure(frames)
/** One that seems to come from the future is so by the little that the clocks are apart, and not by the hours that the code can count. */
const ages = frames.slice(frames.length >> 2).map(latency).filter(age => age !== null).map(age => (age > 1 << 23 ? age - (1 << 24) : age) - ahead).sort((a, b) => a - b)
const sound = new Int16Array((await last('/tmp/sound', 960_000)).slice().buffer)
// A slow computer makes the tone of the test in pieces, with silence between them. So each twentieth of a second is asked for its own.
const piece = 2_400, heard: number[] = []
for (let at = 0; at + piece <= sound.length; at += piece) heard.push(pitch(sound.slice(at, at + piece).buffer))
const loud = heard.filter(tone => tone > 0), right = loud.filter(tone => Math.abs(tone - 440) <= 40)
console.log(`      ${seen.width}x${seen.height} at ${seen.fps} pictures a second, ${seen.unreadable} of ${seen.frames} damaged. From the sender's hand to the display's decoder: median ${Math.round(ages[ages.length >> 1] ?? NaN)} ms, 95 % ${Math.round(ages[Math.floor(ages.length * 0.95)] ?? NaN)} ms, give or take ${Math.ceil(took / 2)}. The tone of 440 Hz is in ${right.length} of the ${loud.length} pieces of sound that are not silent`)
if (seen.frames < 100 || seen.unreadable > seen.frames * 0.05) { console.log('FAIL  the pictures'); process.exit(1) }
if (right.length < 20 || right.length < loud.length / 3) { console.log('FAIL  the tone'); process.exit(1) }
console.log('pass  the pictures and the tone')
process.exit(0)
