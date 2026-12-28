import { expect, test } from 'bun:test'
import { highlight, isLanguage } from '../../src/highlight.ts'

const plain = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

test('a sample keeps every character, whatever is coloured in it', () => {
  const samples: [string, Parameters<typeof highlight>[1]][] = [
    ['core/build-wasm.sh          # writes core/contrail-wasm/pkg\necho "a # b" && x=$#', 'bash'],
    ['const a = await f(\'K7 4M9X\') // or <b> & "c"\n/* two\nlines */ if (x) return `t`', 'js'],
    ['<!-- note -->\n<contrail-button for="film"></contrail-button>\n<!doctype html>', 'html'],
    ['contrail-button { --contrail-accent: #b4381f; } /* a */', 'css'],
    ['[airplay]\narguments = ["-v4l2"] # the decoder', 'toml'],
    ['script-src \'self\' <x>', 'text'],
  ]
  for (const [code, language] of samples) expect(plain(highlight(code, language))).toBe(code)
})

test('comments, strings and the words of a language are told apart', () => {
  expect(highlight('bun run deploy   # goes live', 'bash')).toBe('bun run deploy   <span class="c"># goes live</span>')
  expect(highlight('echo $# "a # b"', 'bash')).toBe('echo $# <span class="s">"a # b"</span>')
  expect(highlight('const a = 1', 'js')).toBe('<span class="k">const</span> a = 1')
  expect(highlight('<video id="film">', 'html')).toBe('&lt;<span class="k">video</span> id=<span class="s">"film"</span>&gt;')
})

test('what is written into the page cannot become part of it', () => {
  expect(highlight('<script>alert(1)</script>', 'text')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
  expect(highlight('"</span><img>"', 'js')).not.toContain('<img>')
  expect(isLanguage('bash')).toBe(true)
  expect(isLanguage('cobol')).toBe(false)
})
