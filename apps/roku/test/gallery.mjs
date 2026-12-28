// Pictures of every screen of the channel, to look at after a change:
//
//   node --require ./test/buffers.cjs test/gallery.mjs <folder>
//
// They come out of the simulator, not out of a Roku: the layout is the channel's own, and the letters and the
// pictures are drawn by Node's canvas. The channel's components are shown with made-up state by a scene of this
// file, at an hour of its choice, so that the same change gives the same picture.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Channel } from './host.mjs'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, wait } from './world.mjs'

const out = process.argv[2]
if (!out) throw new Error('Where to? node --require ./test/buffers.cjs test/gallery.mjs <folder>')
const only = process.argv.slice(3)

const channel = new Channel()
const link = 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=3q2-7wAAAAAAAAAAAAAAAA'
const home = (link) => link.replaceAll('contrail.sh', '192.168.178.120:8443')

const offer = { code: ['K7', '4M9X'], site: 'contrail.sh', url: link }
const values = { name: 'Kitchen TV', relay: 'contrail.sh', approval: 'onscreen', place: { name: 'Chicago', country: 'US', lat: '41.85', lon: '-87.65' } }
const devices = [{ id: 'a', name: 'Sam’s laptop' }, { id: 'b', name: 'Ada’s phone' }, { id: 'c', name: 'Kitchen tablet' }]
const partly = { temp: 14, picture: 'weather-5' }

/** hour, and what each component is given. */
const screens = {
  evening: { hour: 18.5, face: { offer, weather: partly } },
  noon: { hour: 13, face: { offer, weather: partly } },
  dusk: { hour: 19.2, face: { offer, weather: { temp: 9, picture: 'weather-6' } } },
  night: { hour: 22.5, face: { offer, weather: { temp: -3, picture: 'weather-2' } } },
  morning: { hour: 7.2, face: { offer } },
  grey: { hour: 12, grey: true, face: { offer, weather: { temp: 6, picture: 'weather-9' } } },
  'relay-at-home': { hour: 16.5, face: { offer: { code: ['K7', '4M9X'], site: 'https://192.168.178.120:8443', url: home(link) } } },
  'no-relay': { hour: 9, face: { offer: { code: ['K7', '4M9X'], url: 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=&a=192.168.178.120:27272#k=3q2-7wAAAAAAAAAAAAAAAA' } } },
  offline: { hour: 14, face: { offer: { site: 'contrail.sh', url: link, problem: 'offline' } } },
  connecting: { hour: 20.8, face: { offer: { site: 'contrail.sh', url: link, problem: 'connecting' } } },
  unplugged: { hour: 11.5, face: { offer: { problem: 'unplugged' } } },
  broken: { hour: 15, face: { offer: { problem: 'broken' } } },
  'no-code': { hour: 10, face: { offer: { site: 'contrail.sh', url: link } } },
  locked: { hour: 11, face: { offer: { site: 'contrail.sh', url: link, problem: 'locked' } } },
  'long-code': { hour: 17.7, face: { offer: { ...offer, code: ['WMQ8', 'MWQ8'] }, name: 'The big display in the meeting room on the second floor' } },
  prompt: { hour: 13, face: { offer, weather: partly }, prompt: { id: 1, name: 'Sam’s laptop', seconds: 60, waiting: 0 } },
  'prompt-queue': { hour: 22.5, face: { offer }, prompt: { id: 1, name: 'Александра’s phone 平板', seconds: 60, waiting: 2 }, keys: ['right'] },
  corner: { corner: { offer } },
  'corner-relay-at-home': { corner: { offer: { code: ['K7', '4M9X'], site: 'https://192.168.178.120:8443', url: home(link) } } },
  'corner-long-code': { corner: { offer: { ...offer, code: ['WMQ8', 'MWQ8'] } } },
  'corner-no-code': { corner: { offer: { site: 'contrail.sh', url: link } } },
  'corner-no-relay': { corner: { offer: { code: ['K7', '4M9X'], url: 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=&a=192.168.178.120:27272#k=3q2-7wAAAAAAAAAAAAAAAA' } } },
  'corner-offline': { corner: { offer: { site: 'contrail.sh', url: link, problem: 'offline' } } },
  settings: { hour: 13, face: { offer }, settings: { values, devices } },
  'names-from-everywhere': { hour: 18.5, face: { offer, name: 'Кухня' }, settings: { values: { ...values, name: 'Кухня' }, devices: [{ id: 'a', name: '田中さんのノートパソコン' }, { id: 'b', name: 'A name that goes on and on, right up to the sixty-four letters it may' }] }, keys: ['down', 'down', 'down', 'OK'] },
  'settings-who': { hour: 22.5, face: { offer }, settings: { values, devices }, keys: ['down', 'OK', 'down'] },
  'settings-devices': { hour: 18.5, face: { offer }, settings: { values, devices }, keys: ['down', 'down', 'down', 'OK', 'OK'] },
}

const copy = copyOfTheChannel()
copy.add('components/Gallery.xml', `<?xml version="1.0" encoding="utf-8"?>
<component name="Gallery" extends="Scene">
  <interface><field id="show" type="string" onChange="onShow" /></interface>
  <script type="text/brightscript" uri="pkg:/components/Gallery.brs" />
  <children><Sky id="sky" /><Face id="face" /><Rectangle id="film" width="1920" height="1080" color="0x8a9a8cff" visible="false" /><Corner id="corner" /><Settings id="settings" /><Prompt id="prompt" /></children>
</component>`)
copy.add('components/Gallery.brs', `sub onShow()
    all = ParseJson(m.top.show)
    if all.corner <> invalid
        m.top.findNode("film").visible = true
        m.top.findNode("corner").offer = all.corner.offer
        m.top.findNode("corner").asked = true
        return
    end if
    sky = m.top.findNode("sky")
    sky.grey = all.grey = true
    sky.minute = all.minute
    face = m.top.findNode("face")
    face.dark = sky.dark
    face.minute = all.minute
    face.name = "Kitchen TV"
    for each id in ["face", "settings"]
        if all[id] <> invalid
            for each key in all[id]
                m.top.findNode(id)[key] = all[id][key]
            end for
        end if
    end for
    if all.settings <> invalid then m.top.findNode("settings").open = true
    if all.prompt <> invalid then m.top.findNode("prompt").question = all.prompt
end sub`)
copy.change('source/main.brs', '"MainScene"', '"Gallery"')
copy.change('source/main.brs', /if args <> invalid[\s\S]*?\n    end if\n/, `for each file in ParseJson(args.pictures)
        b = CreateObject("roByteArray")
        b.FromHexString(file.hex)
        b.WriteFile(file.uri)
    end for
    scene.show = args.show\n`)
copy.change('components/Face.brs', 'minute = time.GetHours() * 60 + time.GetMinutes()', 'minute = m.top.minute\n    if minute < 0 then return')

mkdirSync(out, { recursive: true })
for (const [name, { keys = [], hour = 12, ...show }] of Object.entries(screens)) {
  if (only.length && !only.includes(name)) continue
  const shown = show.corner ?? show.face
  const { url } = shown.offer
  const pictures = []
  if (url) {
    const qr = channel.call('qrEncode', url)
    const dots = Math.round(270 / (qr.size + 8))
    pictures.push({ uri: 'tmp:/code.png', hex: channel.call('pngFromLevels', qr.size * dots, channel.call('trailsFromQr', qr, dots)).toString('hex') })
    shown.offer = { ...shown.offer, qr: { uri: 'tmp:/code.png', modules: qr.size, dots } }
  }
  const simulator = await new Simulator().start({ folder: copy.folder, deepLink: { show: JSON.stringify({ ...show, minute: Math.round(hour * 60) }), pictures: JSON.stringify(pictures) } })
  await simulator.until((s) => s.frame, 'A picture')
  await wait(2000)
  for (const key of keys) {
    await simulator.press(key)
    await wait(300)
  }
  await simulator.shoot(join(out, `${name}.png`))
  if (simulator.problems.length) console.error(name, simulator.problems)
  await simulator.stop()
  console.log(name)
}
copy.remove()
process.exit(0)
