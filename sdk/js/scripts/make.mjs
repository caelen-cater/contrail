// Makes src/button/made.ts from button.css, design/tokens.json and design/icons. `--check` fails when it is stale.
import { readFileSync, writeFileSync } from 'node:fs'

const here = new URL('../src/button/', import.meta.url)
const design = new URL('../../../design/', import.meta.url)
const tokens = JSON.parse(readFileSync(new URL('tokens.json', design), 'utf8'))

/** `token(colour-ink)` is the colour itself. Sizes in rem become em: a page decides what a rem is, and some say 10 pixels. */
const token = name => {
  const [group, ...rest] = name.split('-')
  const value = tokens[group]?.[rest.join('-')]
  if (value === undefined) throw new Error(`design/tokens.json has no ${name}`)
  return value.replace(/([\d.]+)rem\b/g, (_, size) => `${Number(size)}em`)
}

const css = readFileSync(new URL('button.css', here), 'utf8')
  .replace(/\/\*[^]*?\*\//g, '')
  .replace(/token\(([\w-]+)\)/g, (_, name) => token(name))
  .replace(/\s+/g, ' ')
  .replace(/\s*([{};,])\s*/g, '$1')
  .replace(/([\w-]): /g, '$1:')
  .replace(/;}/g, '}')
  .trim()

/** Our icons are flat lists of plain elements, one level of `g` at most. */
const drawing = svg => {
  const stack = [[]]
  for (const [, end, tag, attributes, closed] of svg.matchAll(/<(\/?)(\w+)([^>]*?)(\/?)>/g)) {
    if (end) stack.pop()
    else {
      const node = [tag, Object.fromEntries([...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].filter(([, name]) => name !== 'xmlns').map(([, name, value]) => [name, value]))]
      stack.at(-1).push(node)
      if (!closed) stack.push(node)
    }
  }
  return stack[0][0]
}
const send = drawing(readFileSync(new URL('icons/send-to-contrail.svg', design), 'utf8'))

const made = `/** Made by scripts/make.mjs from button.css, design/tokens.json and design/icons. Do not edit. */
import type { Drawing } from './dom.ts'

export const CSS = ${JSON.stringify(css)}

export const SEND: Drawing = ${JSON.stringify(send)}
`
const target = new URL('made.ts', here)
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== made) {
    console.error('sdk/js/src/button/made.ts is out of date. Run: node sdk/js/scripts/make.mjs')
    process.exit(1)
  }
} else {
  writeFileSync(target, made)
}
