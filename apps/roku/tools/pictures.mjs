// Draws the small pictures of the channel: shapes that a Roku stretches (nine-patches), the weather, the mark,
// a trail, and the art for the home screen of the Roku. White ones get their colour on the device. It also writes
// channel/source/look.brs: the colours from design/tokens.json, which picture belongs to which weather, and what
// ink reads best on each sky.
//
//   node tools/pictures.mjs           draw them again, and commit them
//   node tools/pictures.mjs --check   only say whether look.brs is what the tokens and the pictures give
//
// It needs Playwright with Chromium and Pillow, except for --check, which needs neither.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { weatherKind } from '../../receiver-linux/ui/screens/sky/face/weather.js'
import skies from './skies.json' with { type: 'json' }

const here = dirname(fileURLToPath(import.meta.url))
const images = join(here, '../channel/images')
const design = join(here, '../../../design')
const tokens = JSON.parse(readFileSync(join(design, 'tokens.json'), 'utf8'))
const check = process.argv.includes('--check')

// ------------------------------------------------------------------ the weather

const codes = [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99]
const drawings = new Map()
const weather = codes.map((code) => {
  const file = (isDay) => {
    // The mask in some of them has a new name each time.
    const svg = weatherKind({ code, isDay }).svg.replace(/sky-face-gap-\d+/g, 'gap')
    if (!drawings.has(svg)) drawings.set(svg, `weather-${drawings.size + 1}`)
    return drawings.get(svg)
  }
  return { code, day: file(true), night: file(false) }
})

// ------------------------------------------------------------------ shapes

const round = (w, h, r) => `<rect width="${w}" height="${h}" rx="${r}"/>`
const square = (body, w, h = w, view = `0 0 ${w} ${h}`) => ({ body, w, h, view })
/** Rounded only at the top or only at the foot. */
const half = (r, top) => {
  const s = 2 * r + 4
  return top ? `<path d="M0 ${s}V${r}A${r} ${r} 0 0 1 ${r} 0H${s - r}A${r} ${r} 0 0 1 ${s} ${r}V${s}Z"/>` : `<path d="M0 0H${s}V${s - r}A${r} ${r} 0 0 1 ${s - r} ${s}H${r}A${r} ${r} 0 0 1 0 ${s - r}Z"/>`
}
const markup = readFileSync(join(design, 'icons/contrail-mark.svg'), 'utf8')
const mark = markup.replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '')
const markView = /viewBox="([^"]+)"/.exec(markup)[1]
const colour = tokens.colour
const icon = readFileSync(join(design, 'icons/contrail-icon-square.svg'), 'utf8').replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '')
const iconView = /viewBox="([^"]+)"/.exec(readFileSync(join(design, 'icons/contrail-icon-square.svg'), 'utf8'))[1]
const logo = readFileSync(join(design, 'icons/contrail-logo-on-dark.svg'), 'utf8')
const logoView = /viewBox="([^"]+)"/.exec(logo)[1].split(' ').map(Number)
const logoBody = logo.replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '')

const small = {
  // The third is how much of the shape a Roku may not stretch, on each side.
  'sheet.9': { ...square(round(64, 64, 30), 64), fixed: 31 },
  'sheet-top.9': { ...square(half(30, true), 64), fixed: 31 },
  'sheet-foot.9': { ...square(half(30, false), 64), fixed: 31 },
  'pane.9': { ...square(round(100, 100, 48), 100), fixed: 49 },
  'plate.9': { ...square(round(32, 32, 13), 32), fixed: 14 },
  'pill.9': { ...square(round(92, 89, 44.5), 92, 89), fixed: [45, 44] },
  'ring.9': { ...square('<rect x="2.7" y="2.7" width="108.6" height="105.6" rx="52.8" fill="none" stroke="#fff" stroke-width="5.4"/>', 114, 111), fixed: [56, 55] },
  // A shadow of 39 dots of blur around a card with corners of 30.
  'shadow.9': { ...square('<defs><filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="19"/></filter></defs><rect x="60" y="60" width="80" height="80" rx="30" filter="url(#b)"/>', 200), fixed: 98 },
  dash: square('<path d="M0 3 23 .4V5.6Z"/>', 23, 6),
  // Darkens the sky a little behind the name, which is always light.
  shade: square('<defs><radialGradient id="g"><stop stop-color="#040c1c" stop-opacity=".12"/><stop offset=".5" stop-color="#040c1c" stop-opacity=".06"/><stop offset="1" stop-color="#040c1c" stop-opacity="0"/></radialGradient></defs><rect width="320" height="160" fill="url(#g)"/>', 320, 160),
  // Behind the question who may cast, and the trail that says how long there is to answer it.
  dim: square('<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#000" stop-opacity=".34"/><stop offset="1" stop-color="#000" stop-opacity=".74"/></linearGradient></defs><rect width="8" height="540" fill="url(#g)"/>', 8, 540),
  fade: square('<defs><linearGradient id="g"><stop stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><rect width="256" height="4" fill="url(#g)"/>', 256, 4),
  dot: square('<circle cx="12" cy="12" r="12"/>', 24),
  mark: square(mark, 39, 39, markView),
  // Two lines that become one a little way behind the aircraft, wider and fainter the older it is.
  craft: square('<g transform="rotate(90 9 9)"><path d="M9 1.5c.7 0 1.1 1 1.1 2.4v2.8l6 3.9v1.5l-6-1.9v3.2l1.7 1.4v1.2L9 15.1l-2.8.9v-1.2l1.7-1.4v-3.2l-6 1.9v-1.5l6-3.9V3.9C7.9 2.5 8.3 1.5 9 1.5Z"/></g>', 18),
}
for (const [svg, name] of drawings) small[name] = square(svg.replace(/^<svg[^>]*>|<\/svg>$/g, ''), 52, 52, '0 0 24 24')

/** The art that the Roku shows before the channel runs. */
const art = {
  'channel-fhd': [540, 405], 'channel-hd': [290, 218], 'splash-fhd': [1920, 1080], 'splash-hd': [1280, 720], 'splash-sd': [720, 480],
}

async function draw() {
  const { chromium } = createRequire(process.env.PLAYWRIGHT ?? import.meta.url)('playwright')
  const browser = await chromium.launch()
  const page = await browser.newPage()
  mkdirSync(images, { recursive: true })
  const shoot = async (svg, w, h, path, transparent = true) => {
    await page.setViewportSize({ width: w, height: h })
    await page.setContent(`<style>*{margin:0}body{color:#fff;background:${transparent ? 'transparent' : '#000'}}svg{display:block}</style>${svg}`)
    await page.screenshot({ path, omitBackground: transparent })
  }
  const patches = []
  for (const [name, { body, w, h, view, fixed }] of Object.entries(small)) {
    const path = join(images, `${name}.png`)
    await shoot(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${view}" fill="#fff">${body}</svg>`, w, h, path)
    if (fixed) patches.push([path, ...[fixed].flat()])
  }
  const [lx, ly, lw, lh] = logoView
  for (const [name, [w, h]] of Object.entries(art)) {
    const wide = name.startsWith('splash') ? w * 0.18 : w * 0.56
    const scale = wide / lw
    await shoot(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${tokens.mark.ground}"/><g transform="translate(${(w - wide) / 2} ${(h - lh * scale) / 2}) scale(${scale}) translate(${-lx} ${-ly})">${logoBody}</g></svg>`, w, h, join(images, `${name}.png`), false)
  }
  await browser.close()
  const made = spawnSync('python3', [join(here, 'patches.py'), images, JSON.stringify(patches)], { stdio: 'inherit' })
  if (made.status !== 0) process.exit(1)
}

// ------------------------------------------------------------------ look.brs

/** The colours that the screens of the receiver for Linux have on top of the tokens, out of its stylesheets. */
function linuxColours() {
  const ui = join(design, '../apps/receiver-linux/ui')
  const read = (file, pattern) => {
    const [, r, g, b, a = '1'] = pattern.exec(readFileSync(join(ui, file), 'utf8')) ?? []
    if (b === undefined) throw new Error(`${file} has changed: ${pattern} is not in it any more`)
    return `0x${[r, g, b, Math.round(Number(a) * 255)].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
  }
  const face = 'screens/sky/face/face.css'
  return {
    light: read(face, /--f-light: (\d+) (\d+) (\d+);/),
    nightGround: read(face, /--ground: rgb\((\d+) (\d+) (\d+) \/ var\(--glass, ([.\d]+)\)/),
    pane: read('lib/shared.css', /--glass: rgb\((\d+) (\d+) (\d+)\);/),
    plate: read('lib/shared.css', /--glass-plate: rgb\((\d+) (\d+) (\d+)\);/),
    paneShadow: read('lib/shared.css', /--glass-shadow: .*?rgb\((\d+) (\d+) (\d+) \/ ([.\d]+)\)/),
    dayShadow: read(face, /box-shadow: 0 \.15vmin .*?3\.6vmin rgb\((\d+) (\d+) (\d+) \/ ([.\d]+)\)/),
    nightShadow: read(face, /--line: transparent; box-shadow: .*?rgb\((\d+) (\d+) (\d+) \/ ([.\d]+)\)/),
  }
}

/** Whether the words at the foot of each sky need dark ink: measured with the pictures, and kept in inks.json. */
const inks = existsSync(join(here, 'inks.json')) ? JSON.parse(readFileSync(join(here, 'inks.json'), 'utf8')) : {}

function look() {
  const hex = (value) => `"0x${value.slice(1)}ff"`
  const minutes = (hour) => Math.round(hour * 60)
  const lines = [
    "' Made by tools/pictures.mjs from design/tokens.json, the look of the receiver for Linux and the pictures.",
    "' Do not edit.",
    '',
    'function tokenColours() as object',
    '    return {',
    ...Object.entries(colour).map(([name, value]) => `        ${name.replace(/-(.)/g, (_, c) => c.toUpperCase())}: ${hex(value)},`),
    ...Object.entries(linuxColours()).map(([name, value], i, all) => `        ${name}: "${value}"${i < all.length - 1 ? ',' : ''}`),
    '    }',
    'end function',
    '',
    "' The skies by the minute of a day on which the sun is up from 6:06 to 18:54. dark: the words at the foot need",
    "' dark ink. trail: the light on an aircraft and its trail. Under a grey sky none is seen.",
    'function skyPictures() as object',
    '    return {',
    ...['fair', 'grey'].flatMap((group, g) => [
      `        ${group}: [`,
      ...skies.filter((s) => s.name.startsWith(group)).map((s, i, all) => `            { file: "${s.name}", minute: ${minutes(s.hour)}, dark: ${inks[s.name].dark}${s.trail ? `, trail: ${hex(s.trail)}` : ''} }${i < all.length - 1 ? ',' : ''}`),
      `        ]${g === 0 ? ',' : ''}`,
    ]),
    '    }',
    'end function',
    '',
    "' The drawing for a WMO weather code: [by day, by night].",
    'function weatherPictures() as object',
    '    return {',
    ...weather.map(({ code, day, night }, i) => `        "${code}": ["${day}", "${night}"]${i < weather.length - 1 ? ',' : ''}`),
    '    }',
    'end function',
    '',
  ]
  return lines.join('\n')
}

const target = join(here, '../channel/source/look.brs')
if (check) {
  if (readFileSync(target, 'utf8') !== look()) {
    console.error('channel/source/look.brs is out of date. Run: node tools/pictures.mjs')
    process.exit(1)
  }
} else {
  await draw()
  Object.assign(inks, JSON.parse(readFileSync(join(here, 'inks.json'), 'utf8')))
  writeFileSync(target, look())
}
