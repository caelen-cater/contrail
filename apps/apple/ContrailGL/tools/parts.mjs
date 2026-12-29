// Asks a browser what js/parts.js asks this module: node tools/parts.mjs. Needs Playwright, from /opt or from node_modules.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const need = createRequire(import.meta.url), { chromium } = (() => { try { return need('playwright') } catch { return createRequire('/opt/')('playwright') } })()
const text = readFileSync(new URL('../js/parts.js', import.meta.url), 'utf8').replaceAll('export ', '')
const browser = await chromium.launch(), page = await browser.newPage()
const wrong = await page.evaluate(`(() => { ${text}; const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 32 }), gl = canvas.getContext('webgl2', { antialias: false }); gl.getExtension('EXT_color_buffer_float'); const wrong = parts(gl), error = gl.getError(); if (error) wrong.push({ name: 'an error', got: String(error), wanted: '0' }); return wrong })()`)
await browser.close()
for (const { name, got, wanted } of wrong) console.log(`${name}: ${got}, and not ${wanted}`)
console.log(wrong.length ? `${wrong.length} are wrong` : 'a browser says the same'); process.exit(wrong.length ? 1 : 0)
