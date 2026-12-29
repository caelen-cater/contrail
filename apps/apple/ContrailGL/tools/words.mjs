// Writes Sources/ContrailGL/Word.swift: the words of js/context.js, by their numbers. With --check it only says whether they agree.
import { readFileSync, writeFileSync } from 'node:fs'
import { WORDS } from '../js/context.js'
const path = new URL('../Sources/ContrailGL/Word.swift', import.meta.url)
const text = `// Made by tools/words.mjs from js/context.js.\n\n/// The words of the list that the JavaScript side writes.\nenum Word: Int32 {\n${WORDS.map(word => `    case ${word}`).join('\n')}\n}\n`
if (process.argv.includes('--check')) { if (readFileSync(path, 'utf8') !== text) { console.error('Run node apps/apple/ContrailGL/tools/words.mjs'); process.exit(1) } } else writeFileSync(path, text)
