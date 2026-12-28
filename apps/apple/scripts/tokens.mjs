// Writes the colours, sizes and times of design/tokens.json as Swift.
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

const times = Object.entries(tokens.motion).filter(([, value]) => value.endsWith('ms'))
const curves = Object.entries(tokens.motion).filter(([, value]) => value.startsWith('cubic-bezier'))
const marks = side => ['1', '2', '3'].map(n => colour(tokens.mark[`${n}-on-${side}`])).join(',\n            ')

const text = `// Made from design/tokens.json by apps/apple/scripts/tokens.mjs. Change that file, not this one.
import SwiftUI

public enum Tokens {
    public enum Colour {
${lines(Object.entries(tokens.colour), colour)}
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
