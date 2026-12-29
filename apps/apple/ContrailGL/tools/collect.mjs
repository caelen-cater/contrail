// Every program that the sky makes on its way through the steps, the views and the weathers: it runs here with a card that
// draws nothing (null.mjs), and what it hands to that card is written down.
import { Context } from '../js/context.js'
import { Canvas } from '../js/host.js'
import { makeCard } from './null.mjs'

/** @returns {Promise<{ vertex: string, fragment: string, name: string }[]>} */
export async function collect({ engine, land, seed, steps = ['least', 'low', 'good'], pixels = [32, 64], samples = [4], more = async () => {} }) {
  const found = new Map()
  globalThis.document ??= { hidden: false, timeline: null, createElement: () => new Canvas() }
  globalThis.requestAnimationFrame ??= then => setTimeout(() => then(performance.now()), 1)
  const weathers = ['fair', 'overcast', 'rain', 'snow', 'fog', 'storm', 'clear', 'mackerel']
  for (const quality of steps) for (const pixel of pixels) for (const sample of samples) {
    const card = makeCard({ limits: { samples: sample, side: 16384, pixel }, onProgram: (vertex, fragment, name) => found.set(`${vertex}\0${fragment}`, { vertex, fragment, name }) })
    const canvas = new Canvas(960, 540); canvas.context = new Context(card, card.programs, canvas)
    globalThis.Worker = class { postMessage() { this.onmessage?.({ data: land }) } terminate() {} }
    const at = (time, weather, height) => ({ time, camera: { position: [6920, height, -26530], forward: engine.towards(-93, 12), up: [0, 1, 0], fov: 58, moves: [0, 0, 0] }, ...engine.almanac(Date.UTC(2026, 6, 1, 15), 48, 11), weather: engine.weather(weather, { living: true, above: height > 3000 }), flights: engine.traffic(time, { at: [6920, height, -26530], bearing: -93, seed: 11, from: height > 3000 ? 'above' : 'ground', damp: 0.6 }) })
    const sky = await engine.makeSky(canvas, { quality, seed, stays: true, fade: 0, first: at(100, 'fair', 92) }); await sky.whole
    for (const weather of weathers) for (const height of [92, 6200]) for (let i = 0; i < 3; i++) sky.draw(at(200 + i, weather, height))
    await more({ canvas, sky, quality })
    sky.stop()
  }
  return [...found.values()]
}
