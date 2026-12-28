// Draws the picture that other sites show beside a link to this one: a real sky of the display, and the logo.
//
//   node site/tools/og.mjs        (after tools/skies.py, and only when the sky or the logo has changed)
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? '/opt/')('playwright')
const here = new URL('..', import.meta.url).pathname
const data = (path, type) => `data:${type};base64,${readFileSync(path).toString('base64')}`
const logo = readFileSync(`${here}../design/icons/contrail-logo.svg`, 'utf8')
const html = `<!doctype html><style>
  body { margin: 0; width: 1200px; height: 630px; overflow: hidden; color: #fff;
    background: linear-gradient(rgb(10 18 60 / .42), rgb(10 18 60 / .2) 50%, rgb(10 18 60 / 0) 78%), url(${data(`${here}skies/raw/dusk-wide.png`, 'image/png')}) center 100% / cover; }
  svg { position: absolute; left: 84px; top: 196px; height: 118px; width: auto; }
</style>${logo}`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.setContent(html)
await page.screenshot({ path: `${here}public/contrail-sky.jpg`, type: 'jpeg', quality: 84 })
await browser.close()
