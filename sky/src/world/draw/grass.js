// Grass around the eye, once it is close to the ground: tufts of single blades that bend in the wind and take the colour
// of the ground they grow from.
import { program } from '../../gl.js'
import { inside } from '../../math.js'
import { DICE, EARTH, FIELDS, HOME, LANDUSE, MAP, PLOT } from './common.js'

const CELL = 0.42, SPAN = 24, BLADES = 7

const VERTEX = `
layout(location = 0) in vec4 patch_; uniform mat4 turn; uniform vec3 eye; uniform float time, reach;
out vec3 rel; flat out vec3 n, tone; out float up; flat out vec2 root;
${EARTH} ${MAP} ${DICE} ${FIELDS} ${LANDUSE} ${PLOT}
void main() {
  int i = gl_InstanceID, b = gl_VertexID / 3, k = gl_VertexID % 3; ivec2 c = ivec2(patch_.xy) + ivec2(i % ${SPAN}, i / ${SPAN}); uint h = dice2(c); vec2 p = (vec2(c) + vec2(unit(h), unit(again(h)))) * ${CELL};
  uint hb = again(h + uint(b) * 977u); float a = unit(hb) * 6.2832, away = distance(p, eye.xz), grow = 1. - smoothstep(reach * .55, reach, away);
  vec4 fact = factsAt(p); vec2 hp = p - homeSpot.xy; hp = vec2(hp.x * homeSpot.z - hp.y * homeSpot.w, hp.x * homeSpot.w + hp.y * homeSpot.z); float plot = plotAt(hp);
  Field f = fieldAt(bend(p)); Use u = useOf(f); float luck = u.luck, rows, tall = luck < .56 ? .16 : luck < .70 ? .34 : luck < .78 ? .55 : luck < .84 ? .2 : luck < .95 ? .6 : .05; vec3 colour = cropOf(f.id, luck, rows);
  vec4 g2 = textureLod(grain, p / 173. + .3, 0.), g1 = textureLod(grain, p / 1370., 0.); colour *= 1. + .5 * (g2.g - .5) + .55 * (g1.r - .5);
  if (fact.z > .1) { colour = mix(colour, mix(vec3(.050, .085, .027), vec3(.080, .105, .040), smoothstep(.35, .7, g2.g)), smoothstep(.15, .5, fact.z)); tall = mix(tall, .11, smoothstep(.15, .5, fact.z)); }
  if (plot > 0.) { tall = .20 * smoothstep(2.5, .4, plot); colour = mix(vec3(.040, .080, .020), vec3(.058, .100, .028), g2.g); if (boxAt(hp - vec2(.4, 1.), vec2(5.8, 11.)) < .3 || boxAt(hp - vec2(8.3, -2.5), vec2(5.2, 4.6)) < .3) grow = 0.; }
  else if (plot > -9.) { tall = mix(tall, .42, .8); colour = mix(colour, vec3(.085, .110, .038), .7); }
  if (fact.x < 3. || fact.y < .5 + 2.6 * step(.5, fact.z)) grow = 0.;
  float size = tall * (.55 + .9 * unit(again(hb + 1u))) * grow * smoothstep(.0, .3, fact.y - .5); if (size < .01) { gl_Position = vec4(2., 2., 2., 1.); rel = n = tone = vec3(0.); up = 0.; root = p; return; }
  vec2 dir = vec2(cos(a), sin(a)), q = p + (vec2(unit(again(hb + 2u)), unit(again(hb + 3u))) - .5) * ${CELL} * 1.6; float wide = (.006 + .0035 * away * .12) * (1. + tall);
  float gust = sin(time * 1.7 + dot(q, vec2(.35, .22)) + 2. * sin(time * .31 + q.x * .05)) * .5 + .5; vec2 lean = dir * (.25 + .5 * unit(again(hb + 4u))) + vec2(.8, .45) * (.12 + .38 * gust); float t = k == 2 ? 1. : 0.;
  vec2 at = q + (k == 2 ? lean * size : vec2(-dir.y, dir.x) * wide * (k == 0 ? -1. : 1.)); up = t; root = q; rel = fromEye(at, heightAt(q) + t * size * .92, eye);
  n = normalize(vec3(dir.x * .55, .8, dir.y * .55)); tone = colour * mix(vec3(1.05), vec3(1.5, 1.38, 1.1), unit(again(hb + 5u))); gl_Position = turn * vec4(rel, 1.);
}`
const FRAGMENT = air => `
in vec3 rel; flat in vec3 n, tone; in float up; flat in vec2 root; layout(location = 0) out vec4 o; ${EARTH} ${MAP} ${DICE} ${air} ${HOME} uniform sampler2D grain; uniform float lampLight;
void main() {
  float tip = clamp(up, 0., 1.); // a blade is thinner than a pixel, and at its rim the card guesses beyond it
  vec3 at = eye + rel, v = normalize(rel), m = normalize(n), to = sunTo.y < -.02 ? moonTo : sunTo; float w; int l = mapFor(root, 0, w); float dark = smoothstep(.5, -.5, textureLod(shades, onMap(l, root), 0.).r) * shadeAt(at);
  vec3 sun = sunAt(at) + moonAt(at) * step(sunTo.y, -.02); float through_ = pow(max(dot(v, to), 0.), 3.) * tip;
  vec3 tone_ = weathered(tone, .85 * (1. - .5 * tip), .2), c = tone_ * (sun * dark * (max(dot(m, to), 0.) * .8 + .25 * to.y + through_ * 1.2) + skyAt(at, vec3(0., 1., 0.)) * (.55 + .45 * tip)) / PI * (.9 + .4 * tip) + tone * homeGlow(at, vec3(0., 1., 0.)) * (.5 + 1. * tip) + tone * lampLight * textureLod(facts, onMap(l, root), 0.).w;
  o = laid(c, at);
}`

export class Grass {
  constructor(gl, air) {
    this.gl = gl; this.program = program(gl, VERTEX, FRAGMENT(air), 'grass'); this.array = gl.createVertexArray()
  }
  draw(values, planes, reach) {
    const { gl } = this, [ex, ey, ez] = values.eye
    if (values.lift > reach * 0.6) return 0
    this.program.use().set({ ...values, reach }); gl.bindVertexArray(this.array); gl.disableVertexAttribArray(0)
    const size = CELL * SPAN; let count = 0
    for (let j = Math.floor((ez - reach) / size); j <= Math.floor((ez + reach) / size); j++) for (let i = Math.floor((ex - reach) / size); i <= Math.floor((ex + reach) / size); i++) {
      const x = (i + 0.5) * size - ex, z = (j + 0.5) * size - ez, y = -values.lift
      if (Math.hypot(x, z) > reach + size * 0.7 || !inside(planes, x, y, z, size * 0.95)) continue
      gl.vertexAttrib4f(0, i * SPAN, j * SPAN, 0, 0); gl.drawArraysInstanced(gl.TRIANGLES, 0, BLADES * 3, SPAN * SPAN); count += SPAN * SPAN
    }
    gl.bindVertexArray(null)
    return count
  }
}
