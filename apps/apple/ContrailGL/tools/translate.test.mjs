// bun test apps/apple/ContrailGL/tools
import { expect, test } from 'bun:test'
import { named } from './translate.mjs'

test('a program has the name here that Swift finds it by', () => {
  // Tests/ContrailGLTests/PartsTests.swift has the same three.
  expect([['', ''], ['a', 'b'], ['hello wörld …', 'void main() {}'.repeat(50)]].map(texts => named(...texts))).toEqual(['08328807b4eb6fed', 'ab40d7820d408076', '4099992f43a8f910'])
})
