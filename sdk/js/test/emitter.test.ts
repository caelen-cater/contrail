import { afterEach, expect, it, vi } from 'vitest'
import { Emitter } from '../src/emitter.ts'

class Bell extends Emitter<{ ring: number }> {
  ring = (times: number) => this.emit('ring', times)
}

afterEach(() => void vi.unstubAllGlobals())

it('tells everybody, whatever one of them does with it', () => {
  const complain = vi.fn()
  vi.stubGlobal('reportError', complain)
  const bell = new Bell()
  const heard: string[] = []
  const wrong = new TypeError('cannot read toFixed of undefined')
  bell.on('ring', () => { throw wrong })
  const stop = bell.on('ring', times => heard.push(`first ${times}`))
  bell.on('ring', times => heard.push(`second ${times}`))
  expect(() => bell.ring(1)).not.toThrow()
  stop()
  bell.ring(2)
  expect([heard, complain.mock.calls]).toEqual([['first 1', 'second 1', 'second 2'], [[wrong], [wrong]]])
})
