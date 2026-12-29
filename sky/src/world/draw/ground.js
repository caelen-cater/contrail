// The ground and the water on it: one mesh that gets finer towards the eye, and one shader that knows what lies where.
// What the land is made of is worked out for each pixel close by, and from a picture of the whole land further away.
import { program } from '../../gl.js'
import { DICE, EARTH, FIELDS, HOME, LANDUSE, MAP, PLOT } from './common.js'

const SIDE = 32, LEAST = 64, LEVELS = 14

const VERTEX = `
layout(location = 0) in vec2 corner; layout(location = 1) in vec4 tile; // tile: x, z, size, where the next size begins
uniform mat4 turn; uniform vec3 eye, sunTo; uniform float lift; uniform vec2 treeRing;
centroid out vec2 p, q; centroid out vec3 far; centroid out vec2 stand; // at a rim the middle of a pixel may lie outside, where they would be anything
${EARTH} ${MAP} ${FIELDS.replace(/struct Field[^]*$/, '')} uniform sampler2DArray woods; uniform sampler2D grain;
void main() {
  vec2 c = corner, at = tile.xy + c * tile.z;
  float k = smoothstep(.72, .98, length(vec3(at - eye.xz, lift)) / tile.w);
  c -= fract(c * ${SIDE / 2}.) * ${2 / SIDE} * k; at = tile.xy + c * tile.z;
  p = at; q = bend(at); float away = length(vec3(at - eye.xz, lift)), h = heightAt(at), roof = 0.;
  // Beyond the ring of single trees a wood is a layer of crowns that stands as high as they do
  float part = smoothstep(treeRing.x * .45, treeRing.x * .95, away) * smoothstep(12000., 8000., away);
  if (part > 0. && h > 1.) { float w; int l = mapFor(at, 0, w); roof = textureLod(woods, onMap(l, at), 0.).r; if (w < 1.) roof = mix(textureLod(woods, onMap(l + 1, at), 0.).r, roof, w); roof *= part; }
  far = fromEye(at, h + roof * (8.5 + 3. * textureLod(grain, at / 83., 0.).g), eye); stand = vec2(h, roof);
  gl_Position = turn * vec4(far, 1.);
}`

// What the land is made of at one point. at: metres, b: the same in the bent plane of the fields, w: how wide a pixel is
// there along x and y, size: how wide it is on the ground.
export const LAND = `
uniform sampler2D crowns; uniform vec2 houseRing, treeRing;
/** How much of a stretch w wide around g lies between a and b: the edge of a line without steps, however far away it is. */
float between(float g, float a, float b, float w) { return clamp((min(g + w * .5, b) - max(g - w * .5, a)) / w, 0., 1.); }
struct Stuff { vec3 colour; float wood, shadow, open; vec2 lean; };
Stuff landAt(vec2 at, vec2 b, vec2 w, vec4 fact, float size, float away, float height, float steep, vec2 sunQ, float sunFlat) {
  Field f = fieldAt(b); Use u = useOf(f); float r = u.luck, luck = unit(again(f.id + 3u)), moor = u.moor; Stuff s = Stuff(vec3(0.), 0., 0., 1., vec2(0.));
  vec4 g1 = texture(grain, at / 1370.), g2 = texture(grain, at / 173. + .3), g3 = texture(grain, at / 23.);
  float coast = smoothstep(46., 22., fact.x + 26. * (g2.r - .5)) * smoothstep(.0, 6., height - 1.);
  float rows; vec3 c = cropOf(f.id, r, rows); vec2 span = f.high - f.low; bool upright = span.y > span.x; float along = upright ? b.x : b.y, ww = upright ? w.x : w.y;
  c *= 1. + .5 * (g2.g - .5) + .7 * (g1.r - .5) + .35 * (g3.b - .5);
  if (rows > .0 && ww < 14.) {
    float t = fract(along / 21.) * 21.; c *= 1. - .3 * rows * (between(t, 2., 2.7, ww) + between(t, 4.4, 5.1, ww));
    c *= 1. + .10 * rows * sin(along * 6.2832 / 5.25) * smoothstep(3.4, 1.2, ww);
  }
  vec3 rough = mix(vec3(.082, .094, .036), vec3(.135, .115, .060), g1.g) * (1. + .7 * (g2.g - .5));
  vec3 heath = mix(mix(vec3(.078, .066, .040), vec3(.092, .098, .042), g1.b), vec3(.100, .060, .060), smoothstep(.5, .7, g2.b) * .5) * (1. + .6 * (g2.g - .5));
  c = mix(c, heath, moor); c = mix(c, rough, max(coast, smoothstep(.17, .3, steep) * .8));
  // People: lawns, yards of gravel at the street, and from far away their roofs
  float lived = fact.z; vec3 garden = mix(vec3(.050, .085, .027), vec3(.080, .105, .040), smoothstep(.35, .7, g2.g)) * (.75 + .5 * g3.g);
  garden = mix(garden, vec3(.155, .145, .125) * (.8 + .4 * g3.r), smoothstep(5., 3., fact.y + 2. * (g3.b - .5)) * smoothstep(.5, .8, lived));
  float roofs = smoothstep(houseRing.x, houseRing.y, away);
  if (roofs > 0. && lived > .5) { vec2 t = floor(b / vec2(13., 11.)); uint h = dice2(ivec2(t)); garden = mix(garden, mix(mix(vec3(.10, .10, .108), vec3(.20, .115, .085), step(.8, unit(h))), vec3(.42, .40, .36), step(.52, unit(again(h + 1u))) * .8), roofs * step(unit(again(h)), .52)); }
  c = mix(c, garden, smoothstep(.15, .6, lived));
  // The garden of the house: a lawn, beds along its walls, a path to the door
  vec2 h = at - homeSpot.xy; h = vec2(h.x * homeSpot.z - h.y * homeSpot.w, h.x * homeSpot.w + h.y * homeSpot.z); float plot = plotAt(h);
  if (plot > -4.) {
    vec3 lawn = mix(vec3(.040, .080, .020), vec3(.058, .100, .028), g2.g) * (.82 + .36 * g3.g) * (1. + .035 * sin(h.x * 6.2832 / 1.9 + 1.5 * g2.r) * smoothstep(1.2, .3, size));
    float bed = max(between(boxAt(h - vec2(0., -1.), vec2(4., 6.)), -1., 1.1, size), between(boxAt(h - vec2(8.3, -3.6), vec2(4.3, 2.6)), -1., .9, size));
    lawn = mix(lawn, vec3(.052, .040, .028) * (.7 + .6 * g3.r), bed); float path = min(boxAt(h - vec2(8.2, 2.2), vec2(3.2, .75)), boxAt(h - vec2(11.4, -4.), vec2(1.5, 7.)) ); path = min(path, boxAt(h - vec2(14.6, -3.), vec2(4., 1.6)));
    lawn = mix(lawn, vec3(.205, .185, .150) * (.75 + .5 * texture(grain, at / 3.1).r), between(path, -60., 0., size)); c = mix(c, lawn, between(-plot, -60., 0., size)); lived = max(lived, smoothstep(-3., 0., plot));
  }
  float tame = (1. - smoothstep(.1, .4, lived)) * (1. - coast) * (1. - moor * .85);
  if (u.trees && tame > .5) {
    vec4 k = texture(crowns, at / 170.), k2 = texture(crowns, at.yx / 611. + .21); s.lean = (k.xy - .5) * 2.6 + (k2.xy - .5) * .8; s.open = k.z;
    // Firs and broad leaves in stands of their own, each tree a little unlike the next, and a clearing here and there
    float stand_ = smoothstep(.40, .60, g1.b * .7 + g2.b * .3 + .35 * (luck - .5)); vec3 leaf = mix(mix(vec3(.017, .036, .017), vec3(.031, .056, .021), k.w), mix(vec3(.036, .068, .017), vec3(.082, .112, .030), k.w), stand_) * (.86 + .9 * (g1.g + g2.r - 1.)) * mix(vec3(1.), vec3(1.25, .96, .72), step(.86, luck));
    float glade = smoothstep(.70, .76, g2.g + .25 * (g3.g - .5) + .1 * (g1.r - .5)); leaf = mix(leaf, vec3(.085, .110, .040), glade); s.lean *= 1. - glade; s.open = mix(s.open, 1., glade);
    vec4 rim = vec4(between(f.gap.x, -9., 1.5, w.x), between(f.gap.y, -9., 1.5, w.x), between(f.gap.z, -9., 1.5, w.y), between(f.gap.w, -9., 1.5, w.y)); float edge = max(max(rim.x, rim.y), max(rim.z, rim.w));
    c = mix(leaf * 1.25, c * .5, edge * .5); s.wood = (1. - edge * .5) * (1. - .8 * glade); tame = 0.;
  }
  // What stands on the edges: hedges, rows of trees, or a lane between two hedges
  if (tame > .02) {
    float cover = 0., road = 0., shadow = 0.;
    for (int e = 0; e < 4; e++) {
      float k = f.kind[e], g = f.gap[e], ew = e < 2 ? w.x : w.y, toSun = e < 2 ? sunQ.x : sunQ.y; if (e == 1 || e == 3) toSun = -toSun;
      if (g > 60. + ew) continue;
      float half_ = k < 0. ? 5.4 : k < .60 ? 1.5 : k < .74 ? 0. : 3.6, tall = k < 0. ? 2.4 : k < .60 ? 2.2 : k < .74 ? 0. : mix(1.4, 7., smoothstep(treeRing.x * .6, treeRing.x, away));
      if (half_ <= 0.) { c *= 1. - .18 * between(g, -.5, .5, ew); continue; }
      cover = max(cover, between(g, k < 0. ? 2.9 : -half_, half_, ew)); if (k < 0.) road = max(road, between(g, -2., 2., ew));
      if (toSun < 0.) shadow = max(shadow, between(g, half_, half_ + tall * sunFlat * -toSun * (.45 + 1.1 * g2.r), ew));
      else if (k < 0.) shadow = max(shadow, between(g, 0., 2.9, ew) * min(1., tall * sunFlat * toSun / 3.));
    }
    vec4 k = texture(crowns, at / 97. + .4); vec3 leaf = mix(vec3(.030, .055, .018), vec3(.060, .080, .026), k.w) * (.35 + .65 * k.z);
    c = mix(c, mix(vec3(.16, .155, .145), c, .15), road * tame); c = mix(c, leaf, cover * tame); s.shadow = shadow * tame * (1. - cover); s.wood = max(s.wood, .6 * cover * tame);
  }
  // Rock and sand where the land meets the sea
  float bare = smoothstep(.42, .8, steep + .35 * (g3.g - .5) + .3 * (g2.g - .5)) * smoothstep(120., 60., fact.x);
  c = mix(c, mix(vec3(.105, .098, .088), vec3(.20, .185, .16), g3.r) * (.6 + .8 * g2.r), bare);
  float beach = between(fact.x + 5. * (g2.r - .5), -20., 9. + 22. * (g1.r - .42), size) * smoothstep(3.6, 1.6, height) * (1. - smoothstep(.1, .3, lived)) * smoothstep(.32, .16, steep);
  c = mix(c, mix(vec3(.34, .29, .21), vec3(.20, .165, .115), smoothstep(7., 1., fact.x)) * (.85 + .3 * g3.g), beach);
  s.wood *= 1. - max(bare, beach); s.colour = c; return s;
}
`

const FRAGMENT = (air, water) => `
centroid in vec2 p, q; centroid in vec3 far; centroid in vec2 stand; layout(location = 0) out vec4 o;
${EARTH} ${MAP} ${DICE} ${FIELDS} ${LANDUSE} ${air} ${HOME} ${PLOT} ${LAND}
uniform float taps, seaTime, lampLight, procedural, finer; /* how much smaller a pixel of the finished picture is than one of this */ uniform vec4 waveSize, wideAt[3]; uniform sampler2DArray waves, wideLand;
${water}
void main() {
  // At the horizon the pixel beside may lie on no land at all, and the way to it is endless.
  vec2 px = clamp(dFdx(p) * finer, -1e5, 1e5), py = clamp(dFdy(p) * finer, -1e5, 1e5); float size = max(length(px), length(py)), across = abs(px.x * py.y - px.y * py.x) / max(size, 1e-4); // the long and the short side of the pixel on the ground
  vec3 at = eye + far, v = normalize(far);
  float w; int l = mapFor(p, 0, w); vec3 uv = onMap(l, p), uv2 = onMap(l + 1, p); vec4 fact = textureLod(facts, uv, 0.); vec2 lean = texture(slopes, uv).xy; float shade = textureLod(shades, uv, 0.).r;
  if (w < 1.) { fact = mix(textureLod(facts, uv2, 0.), fact, w); lean = mix(texture(slopes, uv2).xy, lean, w); shade = mix(textureLod(shades, uv2, 0.).r, shade, w); }
  float edge = max(abs(dFdx(fact.x)) + abs(dFdy(fact.x)), 1e-3), wet = clamp(.5 - fact.x / edge, 0., 1.);
  if (size > 5. && abs(fact.x) < size * 1.3) { // a river may be narrower than a far pixel is long: look at several places of it
    vec2 far_ = length(px) > length(py) ? px : py; float w4 = max(across + size * .25, .5), dry = max(128., 2.18 * mapAt[l].z); wet = 0.; // the maps count no further than this
    for (int i = 0; i < 4; i++) { float f = textureLod(facts, onMap(l, p + far_ * (float(i) * .25 - .375)), 0.).x; if (f < dry) wet += .25 * clamp(.5 - f / w4, 0., 1.); }
  }
  vec3 c = vec3(0.);
  if (wet < 1.) {
    vec3 n = normalize(vec3(-lean.x, 1., -lean.y)), to = sunTo.y < -.02 ? moonTo : sunTo; float steep = length(lean), soft = max(.4, across * .3), dark = shadeAt(at), sunFlat = min(length(sunTo.xz) / max(sunTo.y, .02), 30.);
    vec3 sun = (sunAt(at) + moonAt(at) * step(sunTo.y, -.02)) / PI, sky = skyAt(at, n) / PI;
    // Close by it is worked out, in several places of a pixel when it covers many things; far away it is looked up
    int far_ = 2; float inside = 1.; for (int i = 0; i < 2; i++) { vec2 e = abs((p - wideAt[i].xy) * wideAt[i].z * 2. - 1.); inside = 1. - smoothstep(.86, .97, max(e.x, e.y)); if (inside > 0.) { far_ = i; break; } }
    // Each picture is good enough from where a pixel is about as wide as its cells. At its rim both rules are blended
    float one = 1. - smoothstep(procedural * .55, procedural, across * wideAt[far_].z * wideAt[far_].w), two = far_ < 2 && inside < 1. ? 1. - smoothstep(procedural * .55, procedural, across * wideAt[far_ + 1].z * wideAt[far_ + 1].w) : one, near = mix(two, one, inside); Stuff s = Stuff(vec3(0.), 0., 0., 0., vec2(0.));
    if (near > 0.) {
      vec2 qx = clamp(dFdx(q) * finer, -1e5, 1e5), qy = clamp(dFdy(q) * finer, -1e5, 1e5), toSun = normalize(sunTo.xz + 1e-5); // the sun's direction in the bent plane
      float area = px.x * py.y - px.y * py.x; vec2 sunward = abs(area) < 1e-12 ? toSun : normalize(qx * (toSun.x * py.y - toSun.y * py.x) / area + qy * (px.x * toSun.y - px.y * toSun.x) / area); int count = int(clamp(ceil(size / 9.), 1., taps)); vec2 each = max((abs(qx) + abs(qy)) / sqrt(float(count)), vec2(.01));
      for (int i = 0; i < count; i++) {
        vec2 j = count == 1 ? vec2(0.) : vec2((float(i) + .5) / float(count) - .5, fract(float(i) * .618034 + .31) - .5);
        Stuff t = landAt(p + px * j.x + py * j.y, q + qx * j.x + qy * j.y, each, fact, size, length(far), stand.x, steep, sunward, sunFlat);
        s.colour += t.colour; s.wood += t.wood; s.shadow += t.shadow; s.open += t.open; s.lean += t.lean;
      }
      float m = 1. / float(count); s.colour *= m; s.wood *= m; s.shadow *= m; s.open *= m; s.lean *= m;
    }
    if (near < 1.) {
      vec4 k = textureGrad(wideLand, vec3((p - wideAt[far_].xy) * wideAt[far_].z, float(far_)), px * wideAt[far_].z, py * wideAt[far_].z);
      float rest = (1. - inside) * (1. - two); if (rest > 0. && far_ < 2) k = mix(k, textureGrad(wideLand, vec3((p - wideAt[far_ + 1].xy) * wideAt[far_ + 1].z, float(far_ + 1)), px * wideAt[far_ + 1].z, py * wideAt[far_ + 1].z), rest / (rest + inside * (1. - one)));
      vec4 r = texture(crowns, p / 170.); Stuff t = Stuff(k.rgb, k.a, 0., mix(1., r.z, k.a), k.a * (r.xy - .5) * 2.6); // crowns still give a wood its grain
      s = Stuff(mix(t.colour, s.colour, near), mix(t.wood, s.wood, near), s.shadow * near, mix(t.open, s.open, near), mix(t.lean, s.lean, near));
    }
    vec3 m = normalize(n + vec3(s.lean.x, 0., s.lean.y)); float facing = max(dot(m, to), 0.), wood = s.wood;
    facing = mix(facing, max(facing * .8 + .2 * (to.y + .15), 0.) * smoothstep(.12, .7, s.open + .35 * to.y), wood);
    dark *= smoothstep(soft + wood, -soft, shade - stand.y * 10. - wood * (1. - stand.y) * 9.) * (1. - .85 * s.shadow);
    if (lying.x + lying.y > 0.) { vec4 k1 = texture(crowns, p / 47.), k2 = texture(crowns, p.yx / 383. + .37); // The wind blows it off the ridges of ploughed land and out of rough grass, and hedges and woods keep little
      vec4 k3 = texture(grain, p / 2100. + .4); s.colour = weathered(s.colour, mix(1., .34, wood) * smoothstep(1.3, .55, steep) * (.86 + .14 * k2.g), .55 * k1.r * k2.g + .3 * s.shadow + .75 * (1. - wood) * smoothstep(.48, .72, k3.r) * smoothstep(.16, .06, s.colour.g) + .25 * wood); }
    c = s.colour * (sun * facing * dark + sky * mix(1., .35 + .65 * s.open, wood));
    // A road narrower than a cell of the map would be a row of dots: it is drawn wider there, and paler by as much
    float cells = mix(mapAt[min(l + 1, 4)].z, mapAt[l].z, w), more = .42 * cells * step(3., cells), asphalt = between(fact.y, -30., more, max(abs(dFdx(fact.y)) + abs(dFdy(fact.y)), .02)) * 3. / (3. + more);
    float path = smoothstep(.2, .5, fact.z) * between(fact.y, -1.05, 0., max(across, .02)), kerb = smoothstep(.2, .5, fact.z) * between(fact.y, -1.2, -1.05, max(across, .02));
    vec3 road = mix(mix(vec3(.112, .110, .108), vec3(.175, .168, .155), path), vec3(.21, .205, .19), kerb) * (.88 + .24 * texture(grain, p / 5.7).r);
    road = weathered(road, .5, .55 + .35 * path);
    c = mix(c, road * (sun * max(dot(n, to), 0.) * dark + sky), asphalt);
    c += lampLight * fact.w * vec3(.95, .56, .24) * mix(s.colour * 2.6, vec3(.32), asphalt) * (1. - .7 * wood);
    if (length(far) < 900.) c += homeGlow(at, n) * mix(s.colour, vec3(.2), asphalt);
  }
  if (wet > 0.) c = mix(c, water(at, v, -fact.x, size, across, fact.z), wet);
  o = laid(c, at);
}
`

/** The picture of the whole land from above: colour, and how much of it is wood. Drawn once, in pieces. */
const WIDE = `in vec2 spot; layout(location = 0) out vec4 o; ${MAP} ${DICE} ${FIELDS} ${LANDUSE} ${PLOT} ${LAND} uniform vec4 wide; uniform float many;
void main() {
  float cell = 1. / wide.z / wide.w; vec2 p = wide.xy + gl_FragCoord.xy * cell; vec4 sum = vec4(0.);
  for (int i = 0; i < int(many); i++) {
    vec2 at = p + (vec2((float(i) + .5) / many, fract(float(i) * .618034 + .31)) - .5) * cell; float w; int l = mapFor(at, 0, w); vec4 fact = factsAt(at); float steep = length(textureLod(slopes, onMap(l, at), 0.).xy);
    Stuff s = landAt(at, bend(at), vec2(cell / sqrt(many)), fact, cell, 1e5, heightAt(at), steep, vec2(0., 1.), 0.); sum += vec4(mix(s.colour, vec3(.125, .122, .118), between(fact.y, -30., 0., cell)), s.wood);
  }
  o = sum / many;
}`

export class Ground {
  constructor(gl, air, water) {
    this.gl = gl
    this.program = program(gl, VERTEX, FRAGMENT(air, water), 'ground', [], 2) // heights and woods
    this.wide = program(gl, 'out vec2 spot; uniform vec4 part; void main() { spot = vec2(gl_VertexID & 1, gl_VertexID >> 1); gl_Position = vec4(mix(part.xy, part.zw, spot) * 2. - 1., 0., 1.); }', WIDE, 'wide land')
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
  choose(frame, planes, reach, lift, rim) {
    const [ex, ey, ez] = frame.camera.position, out = []
    const seen = Math.sqrt(2 * 6371e3) * (Math.sqrt(Math.max(ey, 2)) + Math.sqrt(1700))
    const visit = (x, z, size, level) => {
      const cx = Math.min(Math.max(ex, x), x + size) - ex, cz = Math.min(Math.max(ez, z), z + size) - ez, flat = Math.hypot(cx, cz)
      if (flat > seen || x > rim[2] || z > rim[3] || x + size < rim[0] || z + size < rim[1]) return
      const mx = x + size / 2, mz = z + size / 2, drop = (Math.hypot(mx, mz) + size) ** 2 / (2 * 6371e3), high = level < 5 ? 600 : 1900
      const low = -drop - 80, top = high - Math.max(0, Math.hypot(mx, mz) - size) ** 2 / (2 * 6371e3)
      for (const n of planes) if ((n[0] > 0 ? x + size - ex : x - ex) * n[0] + (n[1] > 0 ? top - ey : low - ey) * n[1] + (n[2] > 0 ? z + size - ez : z - ez) * n[2] < 0) return
      const away = Math.hypot(flat, lift)
      if (level > 0 && away < reach * size) { const h = size / 2; visit(x, z, h, level - 1); visit(x + h, z, h, level - 1); visit(x, z + h, h, level - 1); visit(x + h, z + h, h, level - 1); return }
      out.push(x, z, size, reach * size * 2)
    }
    const root = LEAST * 2 ** (LEVELS - 1), at = v => Math.floor(v / root) * root
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) visit(at(ex) + a * root, at(ez) + b * root, root, LEVELS - 1)
    // The nearest first, so that hills hide what is behind them before it is painted
    const tiles = []; for (let i = 0; i < out.length; i += 4) tiles.push(out.slice(i, i + 4))
    tiles.sort((a, b) => Math.hypot(a[0] + a[2] / 2 - ex, a[1] + a[2] / 2 - ez) - Math.hypot(b[0] + b[2] / 2 - ex, b[1] + b[2] / 2 - ez))
    return new Float32Array(tiles.flat())
  }
  draw(values, tiles) {
    const { gl } = this
    this.program.use().set(values)
    gl.bindVertexArray(this.array); gl.bindBuffer(gl.ARRAY_BUFFER, this.tiles); gl.bufferData(gl.ARRAY_BUFFER, tiles, gl.STREAM_DRAW)
    gl.drawElementsInstanced(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0, tiles.length / 4)
    gl.bindVertexArray(null)
  }
}
