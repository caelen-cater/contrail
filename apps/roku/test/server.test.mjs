// The WebSocket server for the local network against someone who does not play fair. Its reader is the channel's own,
// and the socket is a stand-in that takes everything. What it does with honest senders is in channel.test.mjs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Channel } from './host.mjs'

const channel = new Channel()
channel.load(`function testSocket() as object
    return {
        sent: []
        Send: function(b, start, count)
            m.sent.push(b)
            return count
        end function
        NotifyWritable: sub(on)
        end sub
        Close: sub()
        end sub
    }
end function

function testConnection() as object
    return { socket: testSocket(), id: 5, name: 3, in: bytesNew(), out: bytesNew(), parts: invalid, since: 0&, closing: false, upgraded: true }
end function

function testHear(connection as object, b as object) as object
    news = []
    connection.in.append(b)
    serverRead({ connections: {} }, connection, news)
    held = 0
    if connection.parts <> invalid then held = connection.parts.body.Count()
    said = []
    for each item in news
        size = 0
        if item.bytes <> invalid then size = item.bytes.Count()
        said.push([item.what, size])
    end for
    code = 0
    for each b in connection.socket.sent
        if b[0] = 136 then code = b[2] * 256 + b[3]
    end for
    return { held: held, said: said, code: code }
end function`, 'server.test')

const TEXT = 1
const BINARY = 2
/** A frame as a client sends it, masked with zeros. */
function frame(kind, size, { last = true, masked = true } = {}) {
  const head = size < 126 ? [size] : size < 65536 ? [126, size >> 8, size & 255] : [127, 0, 0, 0, 0, size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255]
  if (masked) head[0] |= 128
  return Buffer.concat([Buffer.from([(last ? 128 : 0) | kind, ...head]), Buffer.alloc((masked ? 4 : 0) + size)])
}
const fresh = () => {
  const connection = channel.callRaw('testConnection')
  return (bytes) => channel.call('testHear', connection, bytes)
}

test('a message in pieces is one message, up to the size of the largest envelope', () => {
  const hear = fresh()
  for (let piece = 0; piece < 3; piece++) assert.deepEqual(hear(frame(piece ? 0 : BINARY, 16384, { last: false })), { held: 16384 * (piece + 1), said: [], code: 0 })
  assert.deepEqual(hear(frame(0, 16384)), { held: 0, said: [['binary', 65536]], code: 0 })
  assert.deepEqual(hear(frame(BINARY, 65536)).said, [['binary', 65536]])
  assert.deepEqual(hear(frame(TEXT, 4)).said, [['text', 0]])
})

test('one that never ends is ended, and not kept', () => {
  const hear = fresh()
  let most = 0
  for (let piece = 0; ; piece++) {
    assert.ok(piece < 6, 'It takes more and more')
    const { held, said, code } = hear(frame(piece ? 0 : BINARY, 16384, { last: false }))
    most = Math.max(most, held)
    if (!code) continue
    assert.deepEqual([code, said], [4009, [['closed', 0]]])
    break
  }
  assert.equal(most, 65536)
})

test('a frame that is too long is refused before it has come', () => {
  for (const size of [65537, 131072, 2 ** 31]) {
    const { said, code } = fresh()(frame(BINARY, 65537).fill(0, 2).subarray(0, 14).fill(Buffer.from([0, 0, 0, 0, size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255]), 2, 10))
    assert.deepEqual([code, said], [4009, [['closed', 0]]])
  }
})

test('a frame without a mask is refused', () => {
  assert.deepEqual(fresh()(frame(BINARY, 5, { masked: false })).code, 4000)
})
