// Turns programs in GLSL ES 3.00 into Metal's language, with glslang and SPIRV-Cross. Both are tools of the build: nothing of
// them is in the app. What a program is asked for by, and where each of its uniforms lies, goes into a list for js/context.js.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const TYPES = { float: 5126, vec2: 35664, vec3: 35665, vec4: 35666, int: 5124, uint: 35670, /* a yes or no lies there as a whole number */ mat3: 35675, mat4: 35676 }
const run = (tool, words) => {
  const { status, stdout, stderr, error } = spawnSync(tool, words, { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (error) throw new Error(`${tool} is missing. brew install glslang spirv-cross, or apt install glslang-tools spirv-cross`)
  if (status) throw new Error(`${tool} ${words.join(' ')}\n${stdout}\n${stderr}`)
  return stdout
}
/** The one triangle over the whole picture (`WHOLE` in sky/src/gl.js). */
const COVERS = /gl_Position = vec4\(uv \* 2\.0 - 1\.0, [01]\.0, 1\.0\)/
const short = text => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** The same number in Swift and here (Sources/ContrailGL/Find.swift): FNV-1a in 64 bits over the letters of both texts. */
export function named(vertex, fragment) {
  let high = 0xcbf29ce4, low = 0x84222325
  const take = c => { low = (low ^ c) >>> 0; const a = low & 0xffff, b = low >>> 16; let l = a * 0x1b3, m = b * 0x1b3 + (l >>> 16), h = Math.imul(high, 0x1b3) + low * 0x100 + Math.floor(m / 65536); low = ((m & 0xffff) << 16 | (l & 0xffff)) >>> 0; high = h >>> 0 }
  for (const text of [vertex, fragment]) { for (let i = 0; i < text.length; i++) take(text.charCodeAt(i)); take(0) }
  return high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0')
}

/** What a stage asks for, by the head of its function in Metal. */
function asked(text) {
  const head = /\n(?:vertex|fragment) [^\n]*main0\(([^\n]*)\)\n/.exec(text)?.[1] ?? '', images = {}, samplers = {}
  for (const [, kind, name, at] of head.matchAll(/(texture2d_array|texture2d|texture3d|depth2d)<float> (\w+) \[\[texture\((\d+)\)\]\]/g)) images[name] = { at: Number(at), kind }
  for (const [, name, at] of head.matchAll(/sampler (\w+)Smplr \[\[sampler\((\d+)\)\]\]/g)) samplers[name] = Number(at)
  const list = /struct main0_in\n\{([^}]*)\}/.exec(text)?.[1] ?? ''
  return { images, samplers, block: /DefaultUniformBlock& \w+ \[\[buffer\((\d+)\)\]\]/.exec(head)?.[1], corners: [...list.matchAll(/(float\d?) \w+ \[\[attribute\((\d+)\)\]\]/g)].map(([, type, at]) => [Number(at), Number(type.slice(5) || 1)]) }
}

/**
 * What goes from the corners to the pixels is joined by number in Metal's language, and glslang numbers each stage by the order in which it
 * declares them. Where the two stages do not declare them alike, a pixel would be given another one's value, or memory that nobody has written:
 * the card of a Mac and that of an Apple TV hung on it. So the pixels take the numbers of the corners, by name.
 */
function joined(corners, points, name) {
  const list = (text, end) => [...(new RegExp(`struct main0_${end}\\n\\{([^}]*)\\}`).exec(text)?.[1] ?? '').matchAll(/(\w+) (\w+) \[\[user\((locn\d+)\)/g)].map(([, type, own, at]) => ({ type, own, at }))
  const given = new Map(list(corners, 'out').map(one => [one.own, one]))
  return points.replace(/struct main0_in\n\{[^}]*\}/, struct => struct.replace(/(\w+) (\w+) \[\[user\(locn\d+\)/g, (_, type, own) => {
    const from = given.get(own); if (from?.type !== type) throw new Error(`${name}: ${own} is a ${type} for the pixels and ${from ? `a ${from.type}` : 'nothing'} for the corners`)
    return `${type} ${own} [[user(${from.at})`
  }))
}

export function translate(programs, into) {
  const work = join(into, 'work'), metal = join(into, 'metal'); mkdirSync(work, { recursive: true }); rmSync(metal, { recursive: true, force: true }); mkdirSync(metal, { recursive: true })
  const written = new Set(), list = []
  const version = `${run('glslangValidator', ['--version'])}4`
  for (const { vertex, fragment, name = '' } of programs) {
    const id = named(vertex, fragment), store = join(work, `${short(version + vertex + '\0' + fragment)}.json`)
    if (!existsSync(store)) {
      const text = source => source.replace(/^#version 300 es/, '#version 310 es').replaceAll('gl_PointCoord', 'vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y)')
      const paths = Object.fromEntries(['a.vert', 'a.frag', 'v.spv', 'f.spv'].map(file => [file, join(work, file)]))
      writeFileSync(paths['a.vert'], text(vertex)); writeFileSync(paths['a.frag'], text(fragment))
      const both = spawnSync('glslangValidator', ['-V', '-R', '--auto-map-bindings', '--auto-map-locations', '-l', 'a.vert', 'a.frag'], { cwd: work, encoding: 'utf8' })
      if (both.status) throw new Error(`${name}: ${both.stdout}\n${both.stderr}`)
      const cross = (file, more) => run('spirv-cross', [join(work, file), ...more]), ways = ['--msl', '--msl-version', '20300']
      const made = { v: cross('vert.spv', [...ways, '--flip-vert-y', '--fixup-clipspace']), f: cross('frag.spv', ways), told: ['vert.spv', 'frag.spv'].map(file => { const all = JSON.parse(cross(file, ['--reflect'])), block = all.ubos?.[0]; return block ? { size: block.block_size, members: all.types[block.type].members } : { size: 0, members: [] } }) }
      writeFileSync(store, JSON.stringify(made))
    }
    const { v, f: apart, told } = JSON.parse(readFileSync(store, 'utf8')), f = joined(v, apart, name), corners = asked(v), points = asked(f), uniforms = [], images = []
    const largest = told[0].size > told[1].size ? told[0] : told[1], other = largest === told[0] ? told[1] : told[0]
    for (const m of other.members) { const twin = largest.members.find(one => one.name === m.name); if (!twin || twin.offset !== m.offset) throw new Error(`${name}: the two stages do not agree where ${m.name} lies`) }
    for (const m of largest.members) { if (!TYPES[m.type]) throw new Error(`${name}: ${m.name} is a ${m.type}`); uniforms.push([m.name, TYPES[m.type], m.array?.[0] ?? 1, m.offset, m.array_stride ?? 0]) }
    for (const image of new Set([...Object.keys(corners.images), ...Object.keys(points.images)])) {
      const { kind } = corners.images[image] ?? points.images[image]
      uniforms.push([image, { texture2d: 35678, texture3d: 35679, texture2d_array: 36289, depth2d: 35682 }[kind], 1, -1, 0])
      images.push([{ texture2d: 0, depth2d: 0, texture3d: 1, texture2d_array: 2 }[kind], corners.images[image]?.at ?? -1, corners.samplers[image] ?? -1, points.images[image]?.at ?? -1, points.samplers[image] ?? -1])
    }
    const functions = ['v', 'f'].map((stage, n) => { const text = [v, f][n], own = `${stage}_${short(text)}`; if (!written.has(own)) { written.add(own); writeFileSync(join(metal, `${own}.metal`), text.replace(/\bmain0(?=\b|_)/g, own)) } return own })
    // An image of its own number among the uniforms: context.js takes the place in the list for it.
    const from = largest.members.length
    list.push({ id, name, vertex: functions[0], fragment: functions[1], bytes: largest.size, uniforms, images: images.map((image, i) => [from + i, ...image]), blocks: [corners.block === undefined ? -1 : Number(corners.block), points.block === undefined ? -1 : Number(points.block)], corners: corners.corners, covers: COVERS.test(vertex) && !/\bdiscard\b/.test(fragment) })
  }
  writeFileSync(join(into, 'engine/programs.json'), JSON.stringify(list))
  return { programs: list.length, functions: written.size }
}
