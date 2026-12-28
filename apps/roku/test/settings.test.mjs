// The settings with the remote, and the weather, in the simulator. The weather service is a stand-in that gives
// answers which Open-Meteo gave on 28 December 2026.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { Simulator } from './simulator.mjs'
import { copyOfTheChannel, keyboardIsSeen, wait } from './world.mjs'

const forecast = { current: { time: '2026-12-28T00:30', interval: 900, temperature_2m: -3.6, weather_code: 71, is_day: 0 }, daily: { time: ['2026-12-28'], sunrise: ['2026-12-28T07:17'], sunset: ['2026-12-28T16:26'] } }
const towns = { results: [
  { id: 2950159, name: 'Berlin', latitude: 52.52437, longitude: 13.41053, country_code: 'DE', country: 'Germany', admin1: 'State of Berlin' },
  { id: 5083330, name: 'Berlin', latitude: 44.46867, longitude: -71.18508, country_code: 'US', country: 'United States', admin1: 'New Hampshire' },
] }

let server, copy, channel
const asked = []
before(async () => {
  server = createServer((request, response) => {
    asked.push(request.url)
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(request.url.startsWith('/v1/search') ? towns : forecast))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const service = `http://127.0.0.1:${server.address().port}`
  copy = copyOfTheChannel()
  copy.change('components/WeatherTask.brs', 'https://api.open-meteo.com', service)
  copy.change('components/WeatherTask.brs', 'https://geocoding-api.open-meteo.com', service)
  copy.change('components/MainScene.brs', '        m.face.weather = {', '        print "weather "; weather.temp; " "; picture\n        m.face.weather = {')
  channel = new Simulator()
  await channel.start({ folder: copy.folder, registry: { settings: { name: 'Kitchen TV', relay: 'none', place: ['Chicago', 'US', '41.85', '-87.65'].join('\n') } } })
})
after(async () => {
  await channel?.stop()
  server?.close()
  copy?.remove()
})

const kept = (key) => channel.registry?.get(`dev.settings.${key}`)
const press = async (...keys) => {
  for (const key of keys) {
    await channel.press(key)
    await wait(150)
  }
}

/** Waits until the keyboard is there or gone, and a moment more until it has the keys or the settings have them. */
async function keyboard(there) {
  await channel.until(() => keyboardIsSeen(channel) === there, there ? 'The keyboard' : 'The end of the keyboard')
  await wait(600)
}

test('the weather is asked for by the kilometre, and shown', async () => {
  await channel.until(({ prints }) => prints.some((line) => /^weather +-4 /.test(line)), 'The weather')
  assert.match(asked[0], /^\/v1\/forecast\?latitude=41\.85&longitude=-87\.65&/)
  assert.match(asked[0], /temperature_unit=fahrenheit/)
})

test('the name can be changed with the keyboard on the screen', async () => {
  await press('OK', 'OK')
  await keyboard(true)
  await press('right', 'OK', 'down', 'down', 'down', 'down', 'OK')
  await channel.until(() => kept('name') === 'Kitchen TVa', 'The new name')
})

test('who can cast is a choice of three', async () => {
  await keyboard(false)
  await press('down', 'OK', 'down', 'OK')
  await channel.until(() => kept('approval') === 'open', 'The choice')
})

test('a town is found by its name', async () => {
  await wait(300)
  await press('down', 'OK')
  await keyboard(true)
  await press('down', 'down', 'down', 'down', 'OK')
  await channel.until(() => asked.some((url) => url.startsWith('/v1/search?') && url.endsWith('&name=Chicago')), 'The question for the town')
  await keyboard(false)
  await wait(800)
  await press('OK')
  await channel.until(() => kept('place') === ['Berlin', 'DE', '52.52', '13.41'].join('\n'), 'The town')
  await channel.until(() => asked.at(-1).includes('latitude=52.52&longitude=13.41'), 'The weather there')
})

test('nothing went wrong on the way', () => assert.deepEqual(channel.problems, []))
