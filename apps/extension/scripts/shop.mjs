// Draws the pictures for the shops in store/, from those that `node test/looks.mjs --pictures <folder>` takes: `node scripts/shop.mjs <folder>`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const looks = process.argv[2]
if (!looks) throw new Error('Which folder has the pictures?')
const design = new URL('../../../design/', import.meta.url)
const out = fileURLToPath(new URL('../store/', import.meta.url))
const read = path => readFileSync(new URL(path, design))
const data = (type, bytes) => `data:${type};base64,${bytes.toString('base64')}`

const SHOTS = [
  ['displays', 'light', 'This tab,<br>on your TV', 'One press, with its sound.'],
  ['film', 'dark', 'The film itself,<br>in full quality', 'The display fetches it from the page. Close the browser, and it goes on.'],
  ['number', 'light', 'Type a code once', 'After that your displays know your browser.'],
  ['held', 'dark', 'Pause when nobody should look', 'The display keeps the last picture until you go on.'],
  ['settings', 'light', 'No account', 'Open source, and only your display gets what you send.'],
]
const STYLE = `
${read('tokens.css')}
@font-face { font-family: "Mona Sans"; src: url(${data('font/woff2', read('fonts/mona-sans.woff2'))}); font-weight: 200 900; font-stretch: 75% 125%; }
* { box-sizing: border-box; margin: 0; }
body { position: relative; overflow: hidden; font-family: var(--font-text); background: var(--ground); color: var(--text); --ground: var(--colour-haze); --text: var(--colour-text-on-haze); --soft: var(--colour-text-on-haze-soft);
  --m1: var(--mark-1-on-haze); --m2: var(--mark-2-on-haze); --m3: var(--mark-3-on-haze); }
body.dark { --ground: var(--colour-ink); --text: var(--colour-text-on-ink); --soft: var(--colour-text-on-ink-soft); --m1: var(--mark-1-on-ink); --m2: var(--mark-2-on-ink); --m3: var(--mark-3-on-ink); }
.mark-1 { fill: var(--m1); } .mark-2 { fill: var(--m2); } .mark-3 { fill: var(--m3); }
.logo svg { display: block; height: 44px; width: auto; }
.shot .logo { position: absolute; left: 88px; top: 80px; }
.words { position: absolute; left: 88px; top: 0; bottom: 0; width: 600px; display: flex; flex-direction: column; justify-content: center; }
h1 { font-size: 58px; line-height: 1.06; font-weight: 720; font-stretch: 112%; font-variation-settings: "opsz" 60; text-wrap: balance; }
p { margin-top: 22px; max-width: 470px; font-size: 25px; line-height: 1.38; color: var(--soft); text-wrap: pretty; }
.popup { position: absolute; right: 100px; top: 50%; width: 400px; transform: translateY(-50%); max-height: 680px; overflow: hidden; border-radius: 14px;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 10%, transparent), 0 40px 80px -24px color-mix(in srgb, var(--colour-black) 42%, transparent); }
.popup img { display: block; width: 100%; }
.tile { display: grid; place-items: center; }
.tile .logo svg { height: 76px; }
`
const logo = String(read('icons/contrail-logo.svg'))

const browser = await chromium.launch()
const page = await browser.newPage()
async function draw(name, width, height, body, kind) {
  await page.setViewportSize({ width, height })
  await page.setContent(`<!doctype html><style>${STYLE} body { width: ${width}px; height: ${height}px }</style><body class="${kind}"><div class="logo">${logo}</div>${body}</body>`)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(out, `${name}.png`) })
}
for (const [at, [look, scheme, title, text]] of SHOTS.entries()) {
  const picture = data('image/png', readFileSync(join(looks, `${look}-${scheme}.png`)))
  await draw(`${at + 1}-${look}`, 1280, 800, `<div class="words"><h1>${title}</h1><p>${text}</p></div><div class="popup"><img src="${picture}"></div>`, `shot ${scheme}`)
}
await draw('tile', 440, 280, '', 'tile dark')
await browser.close()
