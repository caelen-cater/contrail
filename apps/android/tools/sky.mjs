// Takes the shaders and the moon's map out of the sky of the receiver for Linux, so that there is one sky and not two.
//
//   node apps/android/tools/sky.mjs           writes them into the resources of :sky
//   node apps/android/tools/sky.mjs --check   fails when the ones there are not the same
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const from = new URL('../../receiver-linux/ui/screens/sky/scene/', import.meta.url)
const to = new URL('../sky/src/main/resources/sh/contrail/sky/', import.meta.url)
const shaders = await import(new URL('shaders.js', from))
const { SKY } = await import(new URL('painted.js', from))
const { default: moon } = await import(new URL('moon.js', from))

const files = {
  'whole.vert': shaders.WHOLE,
  'sky.frag': SKY,
  'show.frag': shaders.SHOW(false),
  'wet.frag': shaders.SHOW(true),
  'smaller.frag': shaders.SMALLER,
  'blur.frag': shaders.BLUR,
  'trail.vert': shaders.TRAIL_CORNERS,
  'trail.frag': shaders.TRAIL,
  'dot.vert': shaders.DOT_CORNERS,
  'dot.frag': shaders.DOT,
  'pane.vert': shaders.PANE_CORNERS,
  'pane.frag': shaders.PANE,
}

const wanted = Object.entries(files).map(([name, text]) => [name, Buffer.from(`${text.trim()}\n`)])
wanted.push(['moon.jpg', Buffer.from(moon.split(',')[1], 'base64')])

if (process.argv.includes('--check')) {
  const stale = wanted.filter(([name, bytes]) => {
    try { return !readFileSync(new URL(name, to)).equals(bytes) } catch { return true }
  })
  if (stale.length) {
    console.error(`Not the same as in the receiver for Linux: ${stale.map(([name]) => name).join(', ')}. Run: node apps/android/tools/sky.mjs`)
    process.exit(1)
  }
} else {
  mkdirSync(to, { recursive: true })
  for (const [name, bytes] of wanted) writeFileSync(new URL(name, to), bytes)
}
