// Makes the picture that stands for the app on the home screen of a television: the logo on one of the finished skies.
//
//   node apps/android/tools/banner.mjs [<still>] [<out.webp>]
//
// It needs Playwright with Chromium (`bun install` in the root), as the end-to-end tests do.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? new URL('../../../e2e/', import.meta.url))('playwright')

const [still = 'ground-clear-evening', out = new URL('../tv/src/main/res/drawable-xhdpi/banner.webp', import.meta.url)] = process.argv.slice(2)
const data = (path, type) => `data:${type};base64,${readFileSync(new URL(path, import.meta.url)).toString('base64')}`
const sky = data(`../../receiver-linux/ui/screens/sky/stills/${still}.webp`, 'image/webp')
const logo = data('../../../design/icons/contrail-logo-on-dark.svg', 'image/svg+xml')
const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 640, height: 360 } })
// The sky is a little deeper behind the word, so that it is read from across the room.
await page.setContent(`<style>
  body { margin: 0; width: 640px; height: 360px; display: grid; place-items: center; background: url(${sky}) 50% 50% / cover; }
  body::before { content: ''; position: fixed; inset: 0; background: radial-gradient(70% 60% at 50% 50%, rgb(6 14 34 / .42), rgb(6 14 34 / .1) 75%, rgb(6 14 34 / 0)); }
  img { position: relative; width: 356px; }
</style><img src="${logo}">`)
await page.waitForFunction(() => document.querySelector('img').complete)
const picture = await page.screenshot({ type: 'png' })
const webp = await page.evaluate(async png => {
  const image = await createImageBitmap(await (await fetch(png)).blob()), canvas = new OffscreenCanvas(640, 360)
  canvas.getContext('2d').drawImage(image, 0, 0)
  return Array.from(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })).arrayBuffer()))
}, `data:image/png;base64,${picture.toString('base64')}`)
writeFileSync(out, Buffer.from(webp))
await browser.close()
