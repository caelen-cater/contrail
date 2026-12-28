/** The popup's view in an ordinary page, with the make-believe display of the SDK behind it. `looks.mjs` puts a make-believe browser there first. */
import type { ContrailStorage } from '@contrail/sdk'
import { MockContrail, scenario } from '@contrail/sdk/src/mock.ts'
import { lineTo } from '../src/line.ts'
import { Stage } from '../src/stage.ts'
import { mount, type Here } from '../src/ui/view.ts'

const query = new URLSearchParams(location.search)
const { here, needsClick = false } = JSON.parse(query.get('at') ?? '{}') as { here?: Partial<Here>; needsClick?: boolean }

/** A picture like one of somebody's tab. */
function drawTab(): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 })
  const ctx = canvas.getContext('2d')!
  const paint = (colour: string, ...box: [number, number, number, number]) => {
    ctx.fillStyle = colour
    ctx.fillRect(...box)
  }
  paint('#f4efe6', 0, 0, 1280, 720)
  ctx.fillStyle = '#1b2a2f'
  ctx.font = '700 64px "Mona Sans"'
  ctx.fillText('Spring programme', 96, 170)
  ;[180, 250, 220, 310, 280, 370].forEach((high, at) => paint(at === 5 ? '#2f6f62' : '#a7bdb2', 96 + at * 104, 610 - high, 72, high))
  ctx.font = '500 30px "Mona Sans"'
  ctx.fillStyle = '#1b2a2f'
  ;['Six evenings, one a month', 'Room for forty people', 'Tickets from February'].forEach((line, at) => ctx.fillText(line, 800, 330 + at * 60))
  return canvas
}

await document.fonts.load('700 64px "Mona Sans"')
const tab = drawTab()
const stream = () => {
  const made = tab.captureStream(10)
  const timer = setInterval(() => tab.getContext('2d')!.fillRect(0, 0, 1, 1), 100)
  made.getVideoTracks()[0]!.addEventListener('ended', () => clearInterval(timer))
  const context = new AudioContext()
  made.addTrack(context.createMediaStreamDestination().stream.getAudioTracks()[0]!)
  return made
}
navigator.mediaDevices.getDisplayMedia = async () => {
  await new Promise(resolve => setTimeout(resolve, Number(query.get('picker') ?? 0)))
  if (query.has('closes')) throw new DOMException('Permission denied', 'NotAllowedError')
  return stream()
}

const kept = new Map<string, string>()
const storage: ContrailStorage = { get: key => kept.get(key), set: (key, value) => void kept.set(key, value) }
const client = new MockContrail(scenario(query.get('mock') ?? 'start'), Number(query.get('pace') ?? 0.2))
const marks: (string | null)[] = []
const stage = await Stage.with({
  storage, visits: storage, needsClick, tab: async () => stream(), mark: name => marks.push(name), place: async () => 83_000, player() {},
}, client)

const view = mount(document.getElementById('app')!, {
  here: { tab: { id: 1, title: 'Spring programme', can: true }, tabs: 'yes', picture: tab.toDataURL('image/jpeg', 0.8), video: null, moves: false, wish: null, ...here },
  first: stage.shown,
  settingsOnly: query.has('settings'),
  allow: () => view.update({ tabs: 'yes' }),
})
view.connect(lineTo(stage))
Object.assign(window, { stage, client, marks, kept, view })
