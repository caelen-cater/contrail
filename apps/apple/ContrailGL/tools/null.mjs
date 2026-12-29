// A card that draws nothing and says that all is well. With it the sky runs without a screen, in Bun or Node, and says which
// programs it makes (translate.mjs), and what its own work costs a processor (pace.mjs).
const TYPES = { float: 5126, vec2: 35664, vec3: 35665, vec4: 35666, int: 5124, bool: 35670, mat3: 35675, mat4: 35676, sampler2D: 35678, sampler3D: 35679, sampler2DArray: 36289, sampler2DShadow: 35682 }
const IMAGES = [35678, 35679, 36289, 35682]

/** The uniforms of a program as its text has them, good enough to run without its translation. */
export function guessed(texts) {
  const all = new Map(), macros = {}, text = texts.join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '')
  for (const [, name, value] of text.matchAll(/#define\s+(\w+)\s+([\w.]+)\s*$/gm)) macros[name] = value
  for (const [, type, rest] of text.matchAll(/\buniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+([^;]+);/g)) for (const one of rest.split(',')) {
    const [, name, , size] = /^\s*(\w+)\s*(\[(\w+)\])?/.exec(one); if (!TYPES[type]) throw new Error(`What is a ${type}?`)
    all.set(name, [name, TYPES[type], size ? Number(macros[size] ?? size) : 1])
  }
  let at = 0, images = 0
  // What a program declares and does not ask for falls away in truth. Here the sky's own limit of sixteen textures is kept.
  const uniforms = [...all.values()].filter(([, type]) => !IMAGES.includes(type) || ++images <= 16).map(([name, type, size]) => { if (IMAGES.includes(type)) return [name, type, size, -1, 0]; const step = type === 35675 ? 48 : type === 35676 ? 64 : 16, here = [name, type, size, at, step]; at += step * size; return here })
  return { uniforms, bytes: at }
}

export function makeCard({ programs = [], limits = { samples: 4, side: 16384, pixel: 64 }, onProgram = null, seen = null, find = null } = {}) {
  const known = new Map()
  return {
    list: new ArrayBuffer(1 << 20), name: 'nothing', limits, programs, calls: 0, words: 0, taken: 0,
    run(n) { this.calls++; this.words += n; seen?.(this.list, n) },
    take(numbers) { this.taken += numbers.byteLength; return 0 },
    find(vertex, fragment, name = '') {
      if (find) return find(vertex, fragment)
      const key = `${vertex}\0${fragment}`; let at = known.get(key)
      if (at === undefined) { at = programs.length; known.set(key, at); programs.push(guessed([vertex, fragment])); onProgram?.(vertex, fragment, name) }
      return at
    },
    passed: () => true, fetch() {}, took: () => 5e6,
  }
}
