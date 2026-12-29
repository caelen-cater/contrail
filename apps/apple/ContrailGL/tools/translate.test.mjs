// bun test apps/apple/ContrailGL/tools
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { named, translate } from './translate.mjs'

const folder = mkdtempSync(join(tmpdir(), 'contrail-gl-')); mkdirSync(join(folder, 'engine')); afterAll(() => rmSync(folder, { recursive: true }))

test('a program has the name here that Swift finds it by', () => {
  // Tests/ContrailGLTests/PartsTests.swift has the same three.
  expect([['', ''], ['a', 'b'], ['hello wörld …', 'void main() {}'.repeat(50)]].map(texts => named(...texts))).toEqual(['08328807b4eb6fed', 'ab40d7820d408076', '4099992f43a8f910'])
})

test('what goes from the corners to the pixels is joined by name, in whatever order the two declare it', () => {
  const head = '#version 300 es\nprecision highp float;\n'
  translate([{ name: 'turned round', vertex: `${head}uniform float a; flat out float first; out vec4 second; void main() { first = a; second = vec4(a); gl_Position = vec4(0.0); }`, fragment: `${head}uniform vec2 b; flat in float first; in vec4 second; uniform sampler2D picture; out vec4 ink; void main() { ink = second * first + texture(picture, b); }`.replace('flat in float first; in vec4 second', 'in vec4 second; flat in float first') }], folder)
  const [program] = JSON.parse(readFileSync(join(folder, 'engine/programs.json'), 'utf8')), text = name => readFileSync(join(folder, 'metal', `${name}.metal`), 'utf8'), place = (name, own) => new RegExp(`\\b${own} \\[\\[user\\((locn\\d+)`).exec(text(name))[1]
  for (const own of ['first', 'second']) expect(place(program.fragment, own)).toBe(place(program.vertex, own))
  expect(place(program.vertex, 'first')).not.toBe(place(program.vertex, 'second'))
  // Both stages have one block, and every uniform its place in it.
  expect(program.uniforms.map(([name, , , at]) => [name, at])).toEqual([['a', 0], ['b', 8], ['picture', -1]])
})
