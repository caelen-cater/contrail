// Turns tokens.json into tokens.css. `--check` fails when tokens.css is stale.
import { readFileSync, writeFileSync } from 'node:fs'

const dir = new URL('./', import.meta.url)
const tokens = JSON.parse(readFileSync(new URL('tokens.json', dir), 'utf8'))

const lines = ['/* Made from tokens.json by design/build.mjs. Do not edit. */', ':root {']
for (const [group, values] of Object.entries(tokens)) {
  if (group.startsWith('$')) continue
  for (const [name, value] of Object.entries(values)) lines.push(`  --${group}-${name}: ${value};`)
}
const css = lines.concat('}', '').join('\n')

const target = new URL('tokens.css', dir)
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== css) {
    console.error('design/tokens.css is out of date. Run: node design/build.mjs')
    process.exit(1)
  }
} else {
  writeFileSync(target, css)
}
