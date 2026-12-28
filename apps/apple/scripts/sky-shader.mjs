// Translates the shaders of the sky from the receiver for Linux (WebGL) to Metal, so that both displays keep one sky.
//
//   node apps/apple/scripts/sky-shader.mjs           write ContrailSky/Resources/Sky.metal, moon.jpg and ShaderNumbers.swift
//   node apps/apple/scripts/sky-shader.mjs --check   fail when they are not up to date
//
// Each WebGL program becomes a struct: its uniforms, textures and varyings are the members, and its functions the
// methods, so that the body of the shader can stay as it is written. What is different in Metal is named differently
// here (vec3, mod, atan, texture2D), and the entry points at the end are our own.
import { readFileSync, writeFileSync } from 'node:fs'

const from = new URL('../../receiver-linux/ui/screens/sky/scene/', import.meta.url), to = new URL('../ContrailKit/Sources/ContrailSky/', import.meta.url)
const { SKY } = await import(new URL('painted.js', from))
const { default: MOON } = await import(new URL('moon.js', from))
const { SHOW, TRAIL, TRAIL_CORNERS, DOT, DOT_CORNERS, PANE, PANE_CORNERS, SMALLER, BLUR } = await import(new URL('shaders.js', from))

const TYPES = { float: 'float', vec2: 'float2', vec3: 'float3', vec4: 'float4' }
const PART = { float: '.x', vec2: '.xy', vec3: '.xyz', vec4: '' }
// how each picture is read: the noise and what falls come round, the shapes are read pixel by pixel
const READ = { uNoise: 'smooth_round', uFall: 'smooth_round', uShape: 'exact_round', uMoonTex: 'smooth_edge', uOld: 'smooth_edge', uNew: 'smooth_edge', uFrom: 'smooth_edge' }

/** Cuts at the commas that stand outside every bracket. */
function split(text) {
  const out = ['']
  let depth = 0
  for (const letter of text) {
    if (letter === '(' || letter === '[') depth++
    if (letter === ')' || letter === ']') depth--
    if (letter === ',' && !depth) out.push('')
    else out[out.length - 1] += letter
  }
  return out.map(part => part.trim())
}

/** What is common to a program's two halves: its numbers, one float4 for each, in the order in which it names them. */
function translate(name, source, { defines = [] } = {}) {
  const uniforms = [], textures = [], varyings = [], attributes = [], constants = []
  let text = source.replace(/\/\/[^\n]*/g, '').replace(/#ifdef GL_FRAGMENT_PRECISION_HIGH[\s\S]*?#endif/g, '').replace(/precision \w+ float;/g, '')
  text = text.replace(/#define (\w+)\n/g, (_, word) => { defines.push(word); return '' })
  text = text.replace(/#ifdef (\w+)\n([\s\S]*?)#endif/g, (_, word, body) => (defines.includes(word) ? body : ''))
  text = text.replace(/\b(uniform|varying|attribute) (\w+) ([^;]+);/g, (_, what, type, names) => {
    for (const item of split(names)) {
      const [, id, , count] = /^(\w+)(\[(\d+)\])?$/.exec(item)
      if (type === 'sampler2D') textures.push(id)
      else (what === 'uniform' ? uniforms : what === 'varying' ? varyings : attributes).push({ id, type, count: count ? Number(count) : 0 })
    }
    return ''
  })
  text = text.replace(/^const (\w+) ([^;]+);/gm, (_, type, rest) => { constants.push(`constant ${TYPES[type]} ${metal(rest)};`); return '' })
  return { name, uniforms, textures, varyings, attributes, constants, body: metal(text).split('\n').map(line => line.trimEnd()).filter(Boolean).join('\n') }
}

function metal(text) {
  return text
    .replace(/\bmat2\(([^,()]+),([^,()]+),([^,()]+),([^,()]+)\)/g, 'float2x2(float2($1,$2), float2($3,$4))')
    .replace(/\bvec([234])\b/g, 'float$1')
    .replace(/\batan\(/g, 'atan2(').replace(/\bmod\(/g, 'floor_mod(').replace(/\bsmoothstep\(/g, 'rise(')
    .replace(/texture2D\((\w+),/g, (_, id) => `${id}.sample(${READ[id]},`)
    .replace(/void main\(\)/, 'void paint()')
    // a sample is always of the one level there is: Metal would otherwise ask how fast its place changes
    .replace(/\.sample\((\w+),/g, '.look($1,').split('\n').map(looks).join('\n')
}

/** `uX.look(sampler, place)` to `uX.sample(sampler, place, level(0.0))`. */
function looks(line) {
  for (let at; (at = line.indexOf('.look(')) >= 0;) {
    let depth = 1, end = at + 6
    while (depth) { if (line[end] === '(') depth++; if (line[end] === ')') depth--; end++ }
    line = `${line.slice(0, at)}.sample(${line.slice(at + 6, end - 1)}, metal::level(0.0))${line.slice(end)}`
  }
  return line
}

const indent = text => text.split('\n').map(line => (line ? `    ${line}` : '')).join('\n')
const numbers = ({ name, uniforms }) => `struct ${name}Numbers {\n${uniforms.map(({ id, count }) => `    float4 ${id}${count ? `[${count}]` : ''};`).join('\n')}\n};`

function fragment(program, { extra = '' } = {}) {
  const { name, uniforms, textures, varyings, body } = program
  const members = [
    'float4 gl_FragCoord, gl_FragColor;',
    ...uniforms.map(({ id, type, count }) => `${TYPES[type]} ${id}${count ? `[${count}]` : ''};`),
    ...varyings.map(({ id, type }) => `${TYPES[type]} ${id};`),
    ...textures.map(id => `texture2d<float> ${id};`),
  ]
  const given = uniforms.map(({ id, type, count }) => (count ? `for (int i = 0; i < ${count}; i++) it.${id}[i] = numbers.${id}[i]${PART[type]};` : `it.${id} = numbers.${id}${PART[type]};`))
  const pictures = textures.map((id, i) => `texture2d<float> ${id} [[texture(${i})]]`)
  return `struct ${name} {
    ${members.join('\n    ')}

${indent(body)}
};

fragment float4 ${name.toLowerCase()}_fragment(${name}Seen in [[stage_in]], constant ${name}Numbers &numbers [[buffer(0)]]${pictures.map(it => `, ${it}`).join('')}) {
    ${name} it;
    ${[...given, ...textures.map(id => `it.${id} = ${id};`), ...varyings.map(({ id }) => `it.${id} = in.${id};`)].join('\n    ')}
    ${extra || 'it.gl_FragCoord = in.place;'}
    it.paint();
    return it.gl_FragColor;
}`
}

const seen = ({ name, varyings }) => `struct ${name}Seen {\n    float4 place [[position]];\n${varyings.map(({ id, type }) => `    ${TYPES[type]} ${id};`).join('\n')}${varyings.length ? '\n' : ''}};`
/**
 * A pass over the whole picture: one triangle that covers it. A picture that is painted for later keeps its first row at
 * the foot, as WebGL has it, and Metal calls that row the top.
 */
const whole = ({ name }, forLater = false) => `vertex ${name}Seen ${name.toLowerCase()}_vertex(uint corner [[vertex_id]]) {
    float2 a = float2(corner == 1 ? 3.0 : -1.0, corner == 2 ? 3.0 : -1.0);
    ${name}Seen out;
    ${name === 'Sky' ? '' : `out.vAt = float2(a.x, ${forLater ? '-' : ''}a.y) * 0.5 + 0.5;\n    `}out.place = float4(a, 0.0, 1.0);
    return out;
}`
/** The corners of a ribbon, a dot or a pane, through the shader that lays them out in WebGL. */
function corners(program, laid, record, attributes) {
  const { name } = program, all = [...laid.uniforms, ...laid.attributes, ...laid.varyings]
  return `struct ${name}Corners {
    float4 gl_Position;
    ${all.map(({ id, type }) => `${TYPES[type]} ${id};`).join('\n    ')}

${indent(laid.body)}
};

vertex ${name}Seen ${name.toLowerCase()}_vertex(uint corner [[vertex_id]], constant ${name}Numbers &numbers [[buffer(0)]], ${record} [[buffer(1)]]) {
    ${name}Corners it;
    ${laid.uniforms.map(({ id, type }) => `it.${id} = numbers.${id}${PART[type]};`).join('\n    ')}
    ${attributes.join('\n    ')}
    it.paint();
    ${name}Seen out;
    ${['out.place = it.gl_Position;', ...program.varyings.map(({ id }) => `out.${id} = it.${id};`)].join('\n    ')}
    return out;
}`
}

const together = (a, b) => ({ ...a, uniforms: [...a.uniforms, ...b.uniforms.filter(({ id }) => !a.uniforms.some(other => other.id === id))] })
// The display's first row is its top, and the shaders count from the foot.
const upright = 'it.gl_FragCoord = float4(in.place.x, numbers.uHeight.x - in.place.y, 0.0, 1.0);'
const tall = program => ({ ...program, uniforms: [...program.uniforms, { id: 'uHeight', type: 'float', count: 0 }] })

const sky = translate('Sky', SKY), show = tall(translate('Show', SHOW(false))), wet = tall(translate('Wet', SHOW(true)))
const smaller = translate('Smaller', SMALLER), blur = translate('Blur', BLUR)
const trailLaid = translate('Trail', TRAIL_CORNERS), trail = tall(together(translate('Trail', TRAIL), trailLaid))
const dotLaid = translate('Dot', DOT_CORNERS), dot = tall(together(translate('Dot', DOT), dotLaid))
const paneLaid = translate('Pane', PANE_CORNERS), pane = tall(together(translate('Pane', PANE), paneLaid))
const only = (program, laid) => ({ ...laid, uniforms: program.uniforms.filter(({ id }) => laid.uniforms.some(other => other.id === id)) })

const shader = `// Made by apps/apple/scripts/sky-shader.mjs from the sky of the receiver for Linux, whose files say what every line is
// for: apps/receiver-linux/ui/screens/sky/scene/painted.js and shaders.js. Change those, not this one.
#include <metal_stdlib>
using namespace metal;

constexpr sampler smooth_round(filter::linear, address::repeat);
constexpr sampler exact_round(filter::nearest, address::repeat);
constexpr sampler smooth_edge(filter::linear, address::clamp_to_edge);

// In these two WebGL and Metal do not agree: the sign of a remainder, and an edge that falls instead of rising.
static float2 floor_mod(float2 a, float b) { return a - b * floor(a / b); }
static float rise(float from, float to, float x) { float t = clamp((x - from) / (to - from), 0.0f, 1.0f); return t * t * (3.0f - 2.0f * t); }

${sky.constants.join('\n')}

// The sky itself

${numbers(sky)}

${seen(sky)}

${whole(sky)}

${fragment(sky)}

// Smaller and blurred copies of it

${[smaller, blur].map(it => [numbers(it), seen(it), whole(it, true), fragment(it)].join('\n\n')).join('\n\n')}

// What goes on the display: two skies mixed, with and without rain or snow in front

${[show, wet].map(it => [numbers(it), seen(it), whole(it), fragment(it, { extra: upright })].join('\n\n')).join('\n\n')}

// The trails

${numbers(trail)}

${seen(trail)}

struct TrailCorner { float4 one, two, three; };

${corners(trail, only(trail, trailLaid), 'device const TrailCorner *all', ['it.aAt = all[corner].one.xy;', 'it.aLie = float4(all[corner].one.zw, all[corner].two.xy);', 'it.aAir = float3(all[corner].two.zw, all[corner].three.x);', 'it.aLit = all[corner].three.yzw;'])}

${fragment(trail, { extra: upright })}

// The aircraft and their lights

${numbers(dot)}

${seen(dot)}

struct DotCorner { float4 one, ink; };

${corners(dot, only(dot, dotLaid), 'device const DotCorner *all', ['it.aSpot = all[corner].one.xy;', 'it.aCorner = all[corner].one.zw;', 'it.aSize = 0.0;', 'it.aInk = all[corner].ink;'])}

${fragment(dot, { extra: upright })}

// Frosted glass

${numbers(pane)}

${seen(pane)}

${corners(pane, only(pane, paneLaid), 'device const float2 *all', ['it.aAt = all[corner];'])}

${fragment(pane, { extra: upright })}
`

const swift = `// Made by apps/apple/scripts/sky-shader.mjs, together with Sky.metal.

/// The numbers that each shader is given: their names, how many float4 each takes, and the pictures it looks at, all in
/// the order in which Sky.metal has them.
enum ShaderNumbers {
${[sky, smaller, blur, show, wet, trail, dot, pane].map(({ name, uniforms, textures }) => `    static let ${name.toLowerCase()}: [(String, Int)] = [${uniforms.map(({ id, count }) => `("${id}", ${count || 1})`).join(', ')}]
    static let ${name.toLowerCase()}Pictures = [${textures.map(id => `"${id}"`).join(', ')}]`).join('\n')}
}
`

let stale = false
const moon = Buffer.from(MOON.split(',')[1], 'base64')
for (const [file, content] of [['Resources/Sky.metal', shader], ['Resources/moon.jpg', moon], ['ShaderNumbers.swift', swift]]) {
  const url = new URL(file, to), bytes = Buffer.from(content)
  if (!process.argv.includes('--check')) writeFileSync(url, bytes)
  else if (!readFileSync(url).equals(bytes)) { console.error(`${file} is not up to date: run node apps/apple/scripts/sky-shader.mjs`); stale = true }
}
process.exit(stale ? 1 : 0)
