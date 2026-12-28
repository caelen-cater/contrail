/** The conformance suite against the desktop app's way of sending. It is a display itself, and says what to do. */
import { Desk } from './desk.ts'
import { suite } from './suite.ts'
import { until, World } from './world.ts'

const FILM = 'https://example.org/film.mp4'

const world = new World()
const sam = await Desk.start(world, 'sam', await world.relay())
/** What the suite asks for, and how that is done. */
const doing: [RegExp, (...found: string[]) => void][] = [
  [/(http\S+\/c\/\S+#k=\S+)/, link => {
    sam.say(`open ${link}`)
    sam.say(`play ${FILM}`)
  }],
  [/ask for a number. Type (\d+)/, number => void until('the question', () => sam.view?.scene === 'number').then(() => sam.say(`number ${number}`))],
  [/Press pause/, () => sam.say('pause')],
  [/Seek to/, () => sam.say('seek 12000')],
  [/Press play/, () => sam.say('resume')],
  [/Change the volume/, () => sam.say('volume 40')],
  [/Stop the cast/, () => sam.say('stop')],
  [/mirror a screen/, () => sam.say('share screen')],
]
const code = await suite(['sender', '--port', '0', '--wait', '30'], line => {
  for (const [asked, act] of doing) {
    const found = asked.exec(line)
    if (found) act(...found.slice(1))
  }
})
if (code !== 0) console.log(world.logs(60))
await world.close(false)
process.exit(code)
