// The QR code and the PNG files that the channel makes: read back with other people's code.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inflateSync } from 'node:zlib'
import jsQR from 'jsqr'
import { Channel } from './host.mjs'

const channel = new Channel()

/** Reads a PNG as far as png.brs writes them: two bits a dot, no filters. Checks the sums on the way. */
function readPng(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const chunks = {}
  for (let at = 8; at < png.length; ) {
    const size = png.readUInt32BE(at)
    const body = png.subarray(at + 4, at + 8 + size)
    assert.equal(png.readUInt32BE(at + 8 + size), crc(body))
    chunks[body.subarray(0, 4).toString()] = body.subarray(4)
    at += 12 + size
  }
  const [width, height] = [chunks.IHDR.readUInt32BE(0), chunks.IHDR.readUInt32BE(4)]
  const raw = inflateSync(chunks.IDAT)
  const line = 1 + Math.ceil(width / 4)
  const at = (x, y) => (raw[y * line + 1 + (x >> 2)] >> (6 - 2 * (x & 3))) & 3
  return { width, height, at }
}

const crc = (b) => {
  let c = ~0
  for (const x of b) {
    c ^= x
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
  }
  return ~c >>> 0
}

const link = (host, more = '') => `https://${host}/c/mfrggzdfmztwq2lknnwg?r=${host}${more}#k=3q2-7wAAAAAAAAAAAAAAAA`

for (const [name, text, size] of [
  ['the usual link', link('contrail.sh'), 37],
  ['a relay at home', link('192.168.178.120:8443'), 41],
  ['no relay and three addresses', 'https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=&a=192.168.178.120:27272&a=10.0.0.120:27272&a=172.16.100.120:27272#k=3q2-7wAAAAAAAAAAAAAAAA', 49],
  ['a long name', link('contrail.a-rather-long-name.example.org', '&a=192.168.178.120:27272'), 53],
  ['the longest that fits', 'x'.repeat(213), 57],
  ['one letter', 'A', 21],
]) {
  test(`QR code: ${name}`, () => {
    const qr = channel.call('qrEncode', text)
    assert.equal(qr.size, size)
    for (const dots of [4, 6]) {
      const png = channel.call('pngFromLevels', qr.size * dots, channel.call('trailsFromQr', qr, dots))
      const { width, height, at } = readPng(png)
      assert.equal(width, qr.size * dots)
      // With four modules of light around it, as on the card, and twice as large, as a camera sees it.
      const quiet = 4 * dots
      const side = 2 * (width + 2 * quiet)
      const pixels = new Uint8ClampedArray(side * side * 4).fill(255)
      for (let y = 0; y < 2 * height; y++) {
        for (let x = 0; x < 2 * width; x++) {
          const to = 4 * ((y + 2 * quiet) * side + x + 2 * quiet)
          pixels.fill(255 - 85 * at(x >> 1, y >> 1), to, to + 3)
        }
      }
      assert.equal(jsQR(pixels, side, side)?.data, text, `${dots} dots to a module`)
    }
  })
}

test('a text that is too long gives no QR code', () => assert.equal(channel.call('qrEncode', 'x'.repeat(214)), null))
