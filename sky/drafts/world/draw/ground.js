// The ground and the water on it: one mesh that gets finer towards the eye, and one shader that knows what lies where.
import { program, texture } from './gl.js'
import { DICE, EARTH, FIELDS, HOME, LANDUSE, MAP } from './common.js'

const SIDE = 32, LEAST = 64, LEVELS = 14

const VERTEX = `
layout(location = 0) in vec2 corner; layout(location = 1) in vec4 tile; // tile: x, z, size, where the next size begins
uniform mat4 turn; uniform vec3 eye, sunTo; uniform float lift; uniform vec2 treeRing;
out vec2 p, q, sunward; out vec3 far; out float roof;
${EARTH} ${MAP} ${DICE} ${FIELDS} ${LANDUSE}
void main() {
  vec2 c = corner; vec2 at = tile.xy + c * tile.z;
  float k = smoothstep(.72, .98, length(vec3(at - eye.xz, lift)) / tile.w);
  c -= fract(c * ${SIDE / 2}.) * ${2 / SIDE} * k; at = tile.xy + c * tile.z;
  p = at; q = bend(at); float away = length(vec3(at - eye.xz, lift)); roof = 0.;
  // Beyond the ring of single trees a wood is a layer of crowns that stands as high as they do
  float part = smoothstep(treeRing.x * .45, treeRing.x * .95, away) * smoothstep(30000., 16000., away);
  if (part > 0.) { Field f = fieldAt(q); if (useOf(f).trees) { vec2 g = min(f.gap.xz, f.gap.yw); roof = part * smoothstep(1., 9., min(g.x, g.y)) * smoothstep(.12, 0., factsAt(at).z); } }
  vec3 v = fromEye(at, heightAt(at) + roof * (8.5 + 3. * textureLod(grain, at / 83., 0.).g), eye);
  far = v;
  vec2 s = normalize(sunTo.xz + 1e-5); sunward = normalize(bend(at + s * 3.) - q);
  gl_Position = turn * vec4(v, 1.);
}`

const FRAGMENT = air => `
in vec2 p, q, sunward; in vec3 far; in float roof; layout(location = 0) out vec4 o;
${EARTH} ${MAP} ${DICE} ${FIELDS} ${LANDUSE} ${air} ${HOME}
uniform sampler2D crowns; uniform vec2 houseRing; uniform float taps, seaTime, lampLight; uniform vec4 waveSize; uniform sampler2DArray waves, wavesTwo;

/** How much of a stretch w wide around g lies between a and b: the edge of a line without steps, however far away it is. */
float between(float g, float a, float b, float w) { return clamp((min(g + w * .5, b) - max(g - w * .5, a)) / w, 0., 1.); }

struct Light { vec3 sun, sky; vec3 n; float dark, darkWood; };
Light light; vec2 sunQ; float sunFlat; // metres of shadow for a metre of height

vec3 lit(vec3 colour, float facing, float open) { return colour * (light.sun * facing + light.sky * open); }

vec3 cropOf(uint id, float r, out float rows) {
  float v = unit(again(id + 11u)), u = unit(again(id + 12u)); vec3 c; rows = 0.;
  if (r < .56) c = mix(vec3(.044, .080, .024), vec3(.082, .118, .036), v);                     // pasture
  else if (r < .70) { c = mix(vec3(.092, .120, .042), vec3(.135, .145, .058), v); rows = .5; } // hay
  else if (r < .78) { c = mix(vec3(.105, .135, .048), vec3(.165, .160, .066), v); rows = 1.; } // barley, still green
  else if (r < .84) { c = mix(vec3(.038, .072, .022), vec3(.056, .092, .028), v); rows = .8; } // roots
  else if (r < .95) { c = mix(vec3(.200, .165, .075), vec3(.285, .232, .110), v); rows = 1.; } // corn, nearly ripe
  else { c = mix(vec3(.095, .070, .050), vec3(.135, .100, .070), v); rows = .7; }              // ploughed
  return c * mix(vec3(1.), vec3(1.06, 1., .92), u - .5);
}

/** The land without water at one point: q in the bent plane of the fields, w how wide a pixel is there along x and y. */
vec3 landAt(vec2 at, vec2 b, vec2 w, vec4 fact, float size, float away) {
  Field f = fieldAt(b); Use u = useOf(f); vec2 m = u.middle; float r = unit(f.id), luck = unit(again(f.id + 3u)), tilt = u.tilt, moor = u.moor; bool trees = u.trees;
  vec4 g1 = texture(grain, at / 1370.), g2 = texture(grain, at / 173. + .3), g3 = texture(grain, at / 23.);
  float near; int l = mapFor(at, 0, near); float height = heightOn(l, at);
  float coast = smoothstep(46., 22., fact.x + 26. * (g2.r - .5)) * smoothstep(.0, 6., height - 1.);
  float rows; vec3 c = cropOf(f.id, r * mix(.62, 1.12, smoothstep(.25, .7, texture(grain, m / 9700. + .2).b - .8 * tilt)), rows);
  vec2 s = f.high - f.low; bool upright = s.y > s.x; float along = upright ? b.x : b.y, ww = upright ? w.x : w.y;
  c *= 1. + .5 * (g2.g - .5) + .55 * (g1.r - .5) + .35 * (g3.b - .5) * step(size, 30.);
  if (rows > .0) {
    float t = fract(along / 21.) * 21.; c *= 1. - .3 * rows * (between(t, 2., 2.7, ww) + between(t, 4.4, 5.1, ww));
    c *= 1. + .10 * rows * sin(along * 6.2832 / 5.25) * smoothstep(3.4, 1.2, ww) ;
  }
  vec3 rough = mix(vec3(.082, .094, .036), vec3(.135, .115, .060), g1.g) * (1. + .7 * (g2.g - .5));
  vec3 heath = mix(mix(vec3(.078, .066, .040), vec3(.092, .098, .042), g1.b), vec3(.100, .060, .060), smoothstep(.5, .7, g2.b) * .5) * (1. + .6 * (g2.g - .5));
  c = mix(c, heath, moor); c = mix(c, rough, max(coast, smoothstep(.17, .3, length(light.n.xz / light.n.y)) * .8));
  float open = 1., facing = max(dot(light.n, sunTo), 0.);
  // People: lawns, beds, gravel
  float lived = fact.z; vec3 garden = mix(vec3(.060, .092, .030), vec3(.105, .110, .060), step(.55, g3.r)) * (.7 + .6 * g3.g); garden = mix(garden, vec3(.17, .16, .14), step(.68, g2.b + .15 * g3.g) * .7);
  float roofs = smoothstep(houseRing.x, houseRing.y, away); // where houses are too small to be built, their roofs are part of the ground
  if (roofs > 0. && lived > .1) { vec2 t = floor(b / vec2(13., 11.)); uint h = dice2(ivec2(t)); garden = mix(garden, mix(mix(vec3(.10, .10, .108), vec3(.20, .115, .085), step(.8, unit(h))), vec3(.48, .46, .42), step(.52, unit(again(h + 1u))) * .8), roofs * step(unit(again(h)), .52)); }
  c = mix(c, garden, smoothstep(.15, .6, lived));
  float tame = (1. - smoothstep(.1, .4, lived)) * (1. - coast) * (1. - moor * .85);
  vec3 all = lit(c, facing * light.dark, open);
  if (trees && tame > .5) {
    vec4 k = texture(crowns, at / 170.), k2 = texture(crowns, at.yx / 611. + .21); vec3 n = normalize(vec3((k.xy - .5) * 2.6 + (k2.xy - .5) * .8, 1.).xzy + vec3(light.n.x, 0., light.n.z));
    float sun = max(dot(n, sunTo) * .8 + .2 * (sunTo.y + .15), 0.) * smoothstep(.15, .75, k.z + .35 * sunTo.y);
    vec3 leaf = mix(vec3(.022, .046, .013), vec3(.052, .078, .020), k.w) * (.8 + .5 * (g1.g + g2.r - 1.)) * mix(vec3(1.), vec3(1.25, .9, .7), step(.86, luck));
    vec3 canopy = lit(leaf * 1.25, sun * light.darkWood, .35 + .65 * k.z);
    vec4 rim = vec4(between(f.gap.x, -9., 1.5, w.x), between(f.gap.y, -9., 1.5, w.x), between(f.gap.z, -9., 1.5, w.y), between(f.gap.w, -9., 1.5, w.y));
    all = mix(canopy, all * .55, max(max(rim.x, rim.y), max(rim.z, rim.w)) * .5);
    tame = 0.;
  }
  // What stands on the edges: hedges, rows of trees, or a lane between two hedges
  if (tame > .02 && size < 400.) {
    float cover = 0., road = 0., shadow = 0.;
    for (int e = 0; e < 4; e++) {
      float k = f.kind[e], g = f.gap[e], ew = e < 2 ? w.x : w.y, toSun = e < 2 ? sunQ.x : sunQ.y; if (e == 1 || e == 3) toSun = -toSun;
      float half_ = k < 0. ? 5.4 : k < .60 ? 1.5 : k < .74 ? 0. : 3.6, tall = k < 0. ? 2.4 : k < .60 ? 2.2 : k < .74 ? 0. : 8.;
      if (half_ <= 0.) { all *= 1. - .18 * between(g, -.5, .5, ew); continue; }
      float inner = k < 0. ? 2.9 : -1e3;
      cover = max(cover, between(g, k < 0. ? inner : -half_, half_, ew) * (k < 0. ? 1. : 1.)); if (k < 0.) road = max(road, between(g, -2., 2., ew));
      if (toSun < 0.) shadow = max(shadow, between(g, half_, half_ + tall * sunFlat * -toSun, ew));
      if (toSun > 0. && k < 0.) shadow = max(shadow, between(g, 0., 2.9, ew) * min(1., tall * sunFlat * toSun / 3.));
    }
    all = mix(all, lit(c, 0., .8), shadow * tame * .85);
    all = mix(all, lit(mix(vec3(.16, .155, .145), c, .15), facing * light.dark * (1. - shadow), .9), road * tame);
    vec4 k = texture(crowns, at / 97. + .4); vec3 leaf = mix(vec3(.030, .055, .018), vec3(.060, .080, .026), k.w);
    all = mix(all, lit(leaf, (.25 + .75 * k.z) * (sunTo.y * .5 + .28) * light.dark, .7), cover * tame);
  }
  // Rock and sand where the land meets the sea
  float bare = smoothstep(.42, .8, length(light.n.xz) / light.n.y + .35 * (g3.g - .5) + .3 * (g2.g - .5)) * smoothstep(120., 60., fact.x);
  all = mix(all, lit(mix(vec3(.105, .098, .088), vec3(.20, .185, .16), g3.r) * (.6 + .8 * g2.r), facing * light.dark, .8), bare);
  float beach = between(fact.x + 5. * (g2.r - .5), -20., 11. + 16. * (g1.r - .4), size) * smoothstep(3.6, 1.6, height) * (1. - smoothstep(.1, .3, lived)) * smoothstep(.32, .16, length(light.n.xz));
  all = mix(all, lit(mix(vec3(.34, .29, .21), vec3(.20, .165, .115), smoothstep(7., 1., fact.x)) * (.85 + .3 * g3.g), facing * light.dark, 1.), beach);
  return all;
}

vec3 water(vec3 at, vec3 v, float shore, vec2 foot, float size);

void main() {
  vec2 px = dFdx(p), py = dFdy(p), qx = dFdx(q), qy = dFdy(q); float size = max(length(px), length(py)), small = min(length(px), length(py));
  vec3 rel = far, at = eye + rel, v = normalize(rel);
  float w; int l = mapFor(p, 0, w); vec4 fact = factsAt(p);
  vec2 lean = texture(slopes, onMap(l, p)).xy; if (w < 1.) lean = mix(texture(slopes, onMap(l + 1, p)).xy, lean, w);
  light.n = normalize(vec3(-lean.x, 1., -lean.y));
  float shade = textureLod(shades, onMap(l, p), 0.).r; if (w < 1.) shade = mix(textureLod(shades, onMap(l + 1, p), 0.).r, shade, w);
  float soft = max(.4, small * .3);
  light.dark = shadeAt(at); light.darkWood = light.dark * smoothstep(1.5 + soft, -soft, shade - 10.); light.dark *= smoothstep(soft, -soft, shade); light.sun = (sunAt(at) + moonAt(at) * step(sunTo.y, -.02)) / PI; light.sky = skyAt(at, light.n) / PI;
  sunQ = sunward; sunFlat = min(length(sunTo.xz) / max(sunTo.y, .02), 30.);
  float edge = max(abs(dFdx(fact.x)) + abs(dFdy(fact.x)), 1e-3), wet = clamp(.5 - fact.x / edge, 0., 1.);
  vec3 c = vec3(0.);
  if (wet < 1.) {
    // A far pixel covers many things: it is looked at in several places
    float wide = length(qx) + length(qy); int n = int(clamp(ceil(wide / 7.), 1., taps)); vec2 each = (abs(qx) + abs(qy)) / sqrt(float(n));
    for (int i = 0; i < n; i++) {
      vec2 o = n == 1 ? vec2(0.) : vec2((float(i) + .5) / float(n) - .5, fract(float(i) * .618034 + .31) - .5);
      vec2 at2 = p + px * o.x + py * o.y; c += landAt(at2, q + qx * o.x + qy * o.y, max(each, vec2(.01)), fact, size, length(rel));
    }
    c /= float(n);
    float asphalt = between(fact.y, -30., 0., max(abs(dFdx(fact.y)) + abs(dFdy(fact.y)), .02));
    c = mix(c, lit(vec3(.125, .122, .118), max(dot(light.n, sunTo), 0.) * light.dark, .9), asphalt);
    c += lampLight * fact.w * vec3(1., .72, .42) * mix(vec3(.07, .08, .05), vec3(.16), asphalt);
    if (length(rel) < 900.) c += homeGlow(at, light.n) * mix(vec3(.10, .12, .05), vec3(.2), asphalt);
  }
  if (wet > 0.) c = mix(c, water(at, v, -fact.x, vec2(size, small), size), wet);
  vec4 a = airTo(at); o = vec4(c * a.w + a.rgb, 1.);
}
`

export class Ground {
  constructor(gl, air, water) {
    this.gl = gl
    this.program = program(gl, VERTEX, FRAGMENT(air) + water, 'ground')
    this.array = gl.createVertexArray(); gl.bindVertexArray(this.array)
    const points = [], order = []
    for (let j = 0; j <= SIDE; j++) for (let i = 0; i <= SIDE; i++) points.push(i / SIDE, j / SIDE)
    for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) { const k = j * (SIDE + 1) + i; if ((i + j) & 1) order.push(k, k + SIDE + 1, k + 1, k + 1, k + SIDE + 1, k + SIDE + 2); else order.push(k, k + SIDE + 1, k + SIDE + 2, k, k + SIDE + 2, k + 1) }
    const put = (kind, data) => { const b = gl.createBuffer(); gl.bindBuffer(kind, b); gl.bufferData(kind, data, gl.STATIC_DRAW); return b }
    put(gl.ARRAY_BUFFER, new Float32Array(points)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.tiles = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.tiles); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1)
    put(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(order)); gl.bindVertexArray(null)
    this.count = order.length
  }
  /** Which tiles are drawn, how large each is, and what can be left out because it is not in the picture. */
  choose(frame, planes, reach, lift) {
    const [ex, ey, ez] = frame.camera.position, out = []
    const seen = Math.sqrt(2 * 6371e3) * (Math.sqrt(Math.max(ey, 2)) + Math.sqrt(1700))
    const visit = (x, z, size, level) => {
      const cx = Math.min(Math.max(ex, x), x + size) - ex, cz = Math.min(Math.max(ez, z), z + size) - ez, flat = Math.hypot(cx, cz)
      if (flat > seen) return
      const mx = x + size / 2, mz = z + size / 2, drop = (Math.hypot(mx, mz) + size) ** 2 / (2 * 6371e3), high = level < 5 ? 420 : 1900
      const low = -drop - 80, top = high - Math.max(0, Math.hypot(mx, mz) - size) ** 2 / (2 * 6371e3)
      for (const n of planes) if ((n[0] > 0 ? x + size - ex : x - ex) * n[0] + (n[1] > 0 ? top - ey : low - ey) * n[1] + (n[2] > 0 ? z + size - ez : z - ez) * n[2] < 0) return
      const away = Math.hypot(flat, lift)
      if (level > 0 && away < reach * size) { const h = size / 2; visit(x, z, h, level - 1); visit(x + h, z, h, level - 1); visit(x, z + h, h, level - 1); visit(x + h, z + h, h, level - 1); return }
      out.push(x, z, size, reach * size * 2)
    }
    const root = LEAST * 2 ** (LEVELS - 1), at = v => Math.floor(v / root) * root
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) visit(at(ex) + a * root, at(ez) + b * root, root, LEVELS - 1)
    return new Float32Array(out)
  }
  draw(values, tiles) {
    const { gl } = this
    this.program.use().set(values)
    gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.tiles); gl.bufferData(gl.ARRAY_BUFFER, tiles, gl.STREAM_DRAW)
    gl.drawElementsInstanced(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0, tiles.length / 4)
    gl.bindVertexArray(null)
  }
}
