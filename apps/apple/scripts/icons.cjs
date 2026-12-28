// Draws the app icons for every Apple platform from the mark (design/icons). It needs Playwright with Chromium:
//
//   node apps/apple/scripts/icons.cjs
//
// Apple TV moves the layers of an icon against each other, so there every streak of the mark is a layer of its own.
const { mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { chromium } = require(require.resolve('playwright', { paths: [process.env.PLAYWRIGHT ?? '/opt/node-tools', join(__dirname, '../../../e2e')] }))

const root = join(__dirname, '..'), tokens = JSON.parse(readFileSync(join(root, '../../design/tokens.json'), 'utf8')).mark
const STREAKS = [[72, 47, 80, tokens['1-on-ink']], [28, 87, 144, tokens['2-on-ink']], [72, 127, 80, tokens['3-on-ink']]]
const info = { author: 'xcode', version: 1 }

/** The mark in the middle of a picture, `share` of its height, on the ground or on nothing. */
function drawing(width, height, { streaks = STREAKS, ground = true, share = 0.62 * 1.16, corner = 0, inset = 0 } = {}) {
  const side = height * share, scale = side / 200
  const back = ground ? `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#12333b"/><stop offset="1" stop-color="${tokens.ground}"/></linearGradient></defs><rect x="${inset}" y="${inset}" width="${width - 2 * inset}" height="${height - 2 * inset}" rx="${corner}" fill="url(#g)"/>` : ''
  const bars = streaks.map(([x, y, w, fill]) => `<rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="${fill}"/>`).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${back}<g transform="translate(${(width - side) / 2} ${(height - side) / 2}) scale(${scale}) rotate(-45 100 100)">${bars}</g></svg>`
}

async function main() {
  const browser = await chromium.launch(), page = await browser.newPage()
  // The App Store refuses an icon that could be seen through, even where nothing is.
  const save = async (file, width, height, svg, isSolid = false) => {
    await page.setViewportSize({ width, height })
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`)
    mkdirSync(join(file, '..'), { recursive: true })
    await page.screenshot({ path: file, omitBackground: !isSolid })
  }
  const json = (file, content) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, `${JSON.stringify({ ...content, info }, null, 2)}\n`) }

  // The Mac draws its icons with room around them.
  const mac = join(root, 'Mac/Assets.xcassets')
  rmSync(mac, { recursive: true, force: true })
  json(join(mac, 'Contents.json'), {})
  const images = []
  for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
    const pixels = size * scale, filename = `icon-${size}@${scale}x.png`, inset = pixels * 0.0977
    await save(join(mac, 'AppIcon.appiconset', filename), pixels, pixels, drawing(pixels, pixels, { inset, corner: pixels * 0.181, share: 0.62 }))
    images.push({ filename, idiom: 'mac', scale: `${scale}x`, size: `${size}x${size}` })
  }
  json(join(mac, 'AppIcon.appiconset/Contents.json'), { images })

  // An iPhone cuts the corners itself. In its dark look the ground is the system's, and in the tinted one so is the colour.
  const phone = join(root, 'Phone/Assets.xcassets'), looks = []
  rmSync(phone, { recursive: true, force: true })
  json(join(phone, 'Contents.json'), {})
  const greys = STREAKS.map(([x, y, w], i) => [x, y, w, ['#ffffff', '#d0d0d0', '#9a9a9a'][i]])
  for (const [name, what, value] of [['any', {}], ['dark', { ground: false }, 'dark'], ['tinted', { ground: false, streaks: greys }, 'tinted']]) {
    const filename = `icon-${name}.png`
    await save(join(phone, 'AppIcon.appiconset', filename), 1024, 1024, drawing(1024, 1024, { ...what, share: 0.78 }), what.ground !== false)
    looks.push({ filename, idiom: 'universal', platform: 'ios', size: '1024x1024', ...(value && { appearances: [{ appearance: 'luminosity', value }] }) })
  }
  json(join(phone, 'AppIcon.appiconset/Contents.json'), { images: looks })
  // What is there before the first sky: its own blue.
  const launch = hex => ({ 'color-space': 'srgb', components: Object.fromEntries(['red', 'green', 'blue'].map((name, i) => [name, `0x${hex.slice(1 + 2 * i, 3 + 2 * i).toUpperCase()}`]).concat([['alpha', '1.000']])) })
  json(join(phone, 'Launch.colorset/Contents.json'), { colors: [{ idiom: 'universal', color: launch(JSON.parse(readFileSync(join(root, '../../design/tokens.json'), 'utf8')).colour['sky-deep']) }] })

  const tv = join(root, 'TV/Assets.xcassets'), brand = join(tv, 'Icon.brandassets')
  rmSync(tv, { recursive: true, force: true })
  json(join(tv, 'Contents.json'), {})
  const stack = async (name, width, height, scales) => {
    const layers = [['Front', { streaks: [STREAKS[0]], ground: false }], ['Middle', { streaks: [STREAKS[1]], ground: false }], ['Low', { streaks: [STREAKS[2]], ground: false }], ['Back', { streaks: [] }]]
    for (const [layer, what] of layers) {
      const folder = join(brand, `${name}.imagestack`, `${layer}.imagestacklayer`), images = []
      for (const scale of scales) {
        const filename = `${layer.toLowerCase()}@${scale}x.png`
        await save(join(folder, 'Content.imageset', filename), width * scale, height * scale, drawing(width * scale, height * scale, { ...what, share: 0.7 }))
        images.push({ filename, idiom: 'tv', scale: `${scale}x` })
      }
      json(join(folder, 'Content.imageset/Contents.json'), { images })
      json(join(folder, 'Contents.json'), {})
    }
    json(join(brand, `${name}.imagestack`, 'Contents.json'), { layers: layers.map(([layer]) => ({ filename: `${layer}.imagestacklayer` })) })
  }
  await stack('App Icon', 400, 240, [1, 2])
  await stack('App Icon - App Store', 1280, 768, [1])
  for (const [name, width] of [['Top Shelf Image', 1920], ['Top Shelf Image Wide', 2320]]) {
    const images = []
    for (const scale of [1, 2]) {
      const filename = `shelf@${scale}x.png`
      await save(join(brand, `${name}.imageset`, filename), width * scale, 720 * scale, drawing(width * scale, 720 * scale, { share: 0.42 }))
      images.push({ filename, idiom: 'tv', scale: `${scale}x` })
    }
    json(join(brand, `${name}.imageset/Contents.json`), { images })
  }
  json(join(brand, 'Contents.json'), {
    assets: [
      { filename: 'App Icon - App Store.imagestack', idiom: 'tv', role: 'primary-app-icon', size: '1280x768' },
      { filename: 'App Icon.imagestack', idiom: 'tv', role: 'primary-app-icon', size: '400x240' },
      { filename: 'Top Shelf Image Wide.imageset', idiom: 'tv', role: 'top-shelf-image-wide', size: '2320x720' },
      { filename: 'Top Shelf Image.imageset', idiom: 'tv', role: 'top-shelf-image', size: '1920x720' },
    ],
  })
  await browser.close()
}
main()
