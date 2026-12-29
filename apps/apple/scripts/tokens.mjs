// Writes the colours, sizes and times of design/tokens.json as Swift, and with them the few colours that only the style
// sheets of the display and of the page that sends have: nobody types a colour by hand here.
//
//   node apps/apple/scripts/tokens.mjs           write ContrailLook/Tokens.swift
//   node apps/apple/scripts/tokens.mjs --check   fail when it is not up to date
import { readFileSync, writeFileSync } from 'node:fs'

const tokens = JSON.parse(readFileSync(new URL('../../../design/tokens.json', import.meta.url), 'utf8'))
const file = new URL('../ContrailKit/Sources/ContrailLook/Tokens.swift', import.meta.url)

const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())
const colour = hex => {
  const parts = [1, 3, 5].map(at => (parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(4))
  return `Color(.sRGB, red: ${parts[0]}, green: ${parts[1]}, blue: ${parts[2]})`
}
const curve = text => `(${text.match(/[\d.]+/g).map(Number).join(', ')})`
const lines = (entries, write) => entries.map(([name, value]) => `        public static let ${camel(name)} = ${write(value)}`).join('\n')
const seconds = text => String(parseFloat(text) / 1000)

/** Colours that are no tokens: what each is for, the file that has it, and the words before its three numbers there. */
const sheets = {
  display: '../../receiver-linux/ui/lib/shared.css', face: '../../receiver-linux/ui/screens/sky/face/face.css',
  drawing: '../../receiver-linux/ui/screens/sky/face/face.js', page: '../../web/src/styles/send.css',
}
const borrowed = [
  ['glass', 'A pane over video: the question, the small code, a notice', 'display', /--glass: rgb\(([\d ]+)\)/],
  ['glassInk', 'What is written on it', 'display', /--glass-ink: rgb\(([\d ]+)\)/],
  ['glassPlate', 'Under a small QR code', 'display', /--glass-plate: rgb\(([\d ]+)\)/],
  ['glassShadow', 'The shadow of a pane', 'display', /--glass-shadow:[^;]*?rgb\(([\d ]+) \//],
  ['veil', 'Over everything while a question is up', 'display', /inset: 0; background: linear-gradient\(rgb\(([\d ]+) \//],
  ['notice', 'The dot of a notice', 'display', /background: (#ff[\da-f]{4})/],
  ['noticeInk', 'The mark in it', 'display', /color: (#[\da-f]{6}); background: #ff/],
  ['faceDark', 'Ink on a bright sky', 'face', /--f-dark: ([\d ]+);/],
  ['faceLight', 'Ink on a deep one', 'face', /--f-light: ([\d ]+);/],
  ['faceHalo', 'Around light ink', 'face', /--halo: (?!255)([\d ]+);/],
  ['faceGlass', 'The card with the code, from dusk', 'face', /--ground: rgb\(([\d ]+) \/ var\(--glass/],
  ['faceShadow', 'Its shadow by day, and that of a card of the page', 'face', /0 1\.2vmin 3\.6vmin rgb\(([\d ]+) \/ \.16\)/],
  ['faceShadowDark', 'Its shadow from dusk', 'face', /0 1\.2vmin 3\.6vmin rgb\(([\d ]+) \/ \.3\)/],
  ['faceDeep', 'What a dark sky is shaded with, behind words', 'drawing', /mix\(ground, \[([\d, ]+)\], 0\.7\)/],
  ['faceDim', 'Paper by moonlight', 'drawing', /const DIM = \[([\d, ]+)\]/],
  ['skyShade', 'Behind a code that is typed on the sky', 'page', /--shade: 0 0 \.3em rgb\(([\d ]+) \//],
  ['cardShadow', 'Under the card', 'page', /--lift: [^;]*?rgb\(([\d ]+) \//],
  ['frame', 'The rim of the small picture of a display', 'page', /\.tv \{[^}]*background: (#[\da-f]{6})/],
]
const texts = Object.fromEntries(Object.entries(sheets).map(([name, path]) => [name, readFileSync(new URL(path, import.meta.url), 'utf8')]))
const found = borrowed.map(([name, what, sheet, where]) => {
  const at = where.exec(texts[sheet])?.[1]
  if (!at) throw new Error(`${sheets[sheet]} does not say any more what the colour "${name}" is. Look for it there and correct ${where}`)
  const parts = at.startsWith('#') ? [1, 3, 5].map(i => parseInt(at.slice(i, i + 2), 16)) : at.match(/\d+/g).map(Number)
  return `        /// ${what}.\n        public static let ${name} = SIMD3<Double>(${parts.join(', ')}) / 255`
})

const times = Object.entries(tokens.motion).filter(([, value]) => value.endsWith('ms'))
const curves = Object.entries(tokens.motion).filter(([, value]) => value.startsWith('cubic-bezier'))
const marks = side => ['1', '2', '3'].map(n => colour(tokens.mark[`${n}-on-${side}`])).join(',\n            ')

const text = `// Made by apps/apple/scripts/tokens.mjs from design/tokens.json and the style sheets of the display and of the page that
// sends. Change those, not this one.
import SwiftUI

public enum Tokens {
    public enum Colour {
${lines(Object.entries(tokens.colour), colour)}
    }

    /// The colours of the display's face and of the page's card that are no tokens.
    public enum Sheet {
${found.join('\n')}
    }

    /// The three streaks of the mark, from the top.
    public enum Mark {
        public static let onHaze = [
            ${marks('haze')},
        ]
        public static let onInk = [
            ${marks('ink')},
        ]
        public static let ground = ${colour(tokens.mark.ground)}
    }

    public enum Radius {
${lines(Object.entries(tokens.radius), value => `CGFloat(${parseFloat(value)})`)}
    }

    public enum Motion {
${lines(times, seconds)}
${curves.map(([name, value]) => `        /// The two handles of the curve.\n        public static let ${camel(name)}: (Double, Double, Double, Double) = ${curve(value)}`).join('\n')}
    }
}
`

if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== text) {
    console.error('Tokens.swift is not up to date: run node apps/apple/scripts/tokens.mjs')
    process.exit(1)
  }
} else writeFileSync(file, text)
