/**
 * Asks STUN servers for this computer's address, in the way of today and in that of 2003.
 *
 *   bun src/stun.ts stun.cloudflare.com:3478 …
 *
 * libnice, which GStreamer uses, still asks in the old way (RFC 3489, without the magic cookie). A server that
 * ignores that leaves displays on Linux without a public address, and says nothing about it.
 */
import { createSocket } from 'node:dgram'
import { randomBytes } from 'node:crypto'

function answers(host: string, port: number, id: Buffer): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createSocket('udp4')
    const send = () => socket.send(Buffer.concat([Buffer.from([0, 1, 0, 0]), id]), port, host)
    const again = setInterval(send, 700)
    const done = (heard: boolean) => {
      clearInterval(again)
      clearTimeout(timer)
      socket.close()
      resolve(heard)
    }
    const timer = setTimeout(() => done(false), 3000)
    socket.on('error', () => done(false))
    socket.on('message', answer => answer.readUInt16BE(0) === 0x0101 && answer.subarray(4, 20).equals(id) && done(true))
    send()
  })
}

for (const server of process.argv.slice(2)) {
  const [host = '', port = '3478'] = server.split(':')
  const today = await answers(host, Number(port), Buffer.concat([Buffer.from([0x21, 0x12, 0xa4, 0x42]), randomBytes(12)]))
  const old = await answers(host, Number(port), randomBytes(16))
  console.log(`${server}: ${today ? 'answers' : 'does not answer'} as asked today, ${old ? 'answers' : 'does not answer'} as asked in 2003`)
}
