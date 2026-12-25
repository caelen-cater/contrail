// The shader that paints the sky: the air and its light, stars, the moon, thin ice cloud far up, a middle deck of
// small round cloudlets, heap clouds low down or a closed sky, the weather, and the land along the foot of the picture.
// No trails and no aircraft: those are drawn over it on every frame (shaders.js). It is slow, and is meant to be:
// the scene runs it once every second or so into a picture that is not on the page, a strip at a time, and the
// display fades from each finished sky to the next, which is all the movement slow clouds need. Plain WebGL 1. The
// air and the thin cloud grew out of the sky in Tefren.
//
// The clouds are decks of soft noise at true heights over a round earth, seen in true perspective. Heights and
// distances are counted in heights of the heaps' bases: the heaps stand from 1 up, the middle deck lies at 3.2.
//
// What it is given (scene.js, valuesFor), by name. Directions are the camera's own (x to the right, y up, z away
// from the viewer) unless they say "layer": a layer is a flat sheet of sky one unit overhead, and a place on it is
// [east, north], so that clouds stay where they are while the camera turns.
//
//   uRes          the size of the painted sky in pixels. uUnit: its height over 720, for things sized in pixels
//   uTan, uCam    the lens (half the width and half the height of the picture one unit away) and the tilt (sine, cosine)
//   uTurn         cosine and sine of the bearing the camera looks along, to get from its own directions to east and north
//   uSky[5]       the clear air from the horizon to the top of the picture, uGround the land under the horizon
//   uGlow         the light the sun leaves on the horizon. uGlowLook: how much, how tall, and how low the sun is (1 in its last degrees, 0 from 12 up)
//   uSun          where the sun is, and how strongly it shines (0 when it is down or behind a closed sky)
//   uSunFlat      its bearing as a direction along the ground. uSunCol: the colour of its light
//   uSunDisc      the colour of the disc itself. uSunLook: its size, how flat the air near the horizon squeezes it,
//                 how much glare it has around it, how much of the disc shows
//   uMoon         where the moon is, and its phase (0 new, 0.5 full). uMoonX, uMoonY: two directions across its face,
//                 the first towards the sun. uMoonLook: its size, how much of it shows, whether the map has loaded, how much day there is
//   uLight        where the light on the clouds comes from: the sun, or the moon at night
//   uLightLay     the same, flat on a layer, east and north
//   uLowLit, uLowShade, uHighLit, uHighShade     light and shade on low cloud and on what is far up
//   uCloud        how much heap cloud (0 to 1), how closed the sky is, how much thin high cloud
//   uHeap         the heaps: how many units of their field go to one height of their bases (a unit is 8 of its
//                 pixels), how strong the field must be to grow a heap, how deep their deck is (0.38 to 0.62: the
//                 shader makes its own depth of it), how far one can see through the air under them
//   uWet          rain, snow, fog, storm, each 0 to 1
//   uDrift        how far the wind has carried the low clouds (xy) and the high ones (zw)
//   uDrift2       the same for a closed sky and the middle deck (xy), and for the veils of rain and fog (zw)
//   uTime         four clocks: seconds for the stars' twinkle, the slow change of the heaps' shape, seconds, and a seed
//   uNight        how many stars, how much moonlight, how much daylight, how dark
//   uFlash        lightning: where on the low layer (east, north), and how strong just now
//   uStarX, uStarY, uStarZ   the sky of the stars: a direction of the camera's, measured along these three, is a
//                 place among the stars. They turn about the pole with the hour
//   uNoise        256 by 256 random numbers (noise.js). uMoonTex: the moon's map. uShape: the fields the decks are made of (noise.js)
//
// Clocks and drifts start again from nought now and then (scene.js, CLOCKS and drifted), and nothing may jump when
// they do. So every number a noise is scaled by after a drift or a clock has been added must bring the noise round to
// where it was: a drift or clock that starts again at W needs W times the scale to be a multiple of what the noise
// repeats after (256 for uNoise and for every field of uShape). That is why the low clouds' drift starts again at
// 32 and is read at 8 pixels to the unit, why the middle deck's scales (36, 140 and 390, in pixels to a unit of a
// drift that starts again at 2560) are tenths, why the thin cloud's (0.55, 0.6, 1, 1.5, 2.2, 3 and 4, of a drift that
// starts again at 5120) are twentieths, why the lobes move a whole pixel to a unit of their clock, and why fbm doubles
// exactly. Keep to it when adding a layer.
//
// Two things this renderer's slowest home (Mesa's llvmpipe, in a receiver without a graphics card) asks for. It
// runs every statement for every pixel whatever "if" it stands in, and only a loop is cut short: so what a deck
// costs is its steps times the looks in a step, and everything that can be asked once for a pixel is asked outside
// the loop. And it rounds a smoothed read of a texture to eight bits, which cuts a smooth field into steps: so the
// fields of uShape are read pixel by pixel, and smoothed here (baked).
//
// What it hands back besides the colour: in alpha, how much of what is far up is hidden at this pixel (low cloud,
// the middle deck, a closed sky, rain, fog, the land). The trails and the aircraft are drawn that much fainter.

const HEAD = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`

export const SKY = HEAD + `
uniform vec2 uRes, uTan, uCam, uTurn, uSunFlat, uLightLay;
uniform float uUnit;
uniform sampler2D uNoise, uMoonTex, uShape;
uniform vec3 uSky[5];
uniform vec3 uGround, uGlow, uSunCol, uSunDisc, uLowLit, uLowShade, uHighLit, uHighShade, uMoonX, uMoonY, uFlash, uStarX, uStarY, uStarZ;
uniform vec4 uSun, uSunLook, uGlowLook, uMoon, uMoonLook, uLight, uCloud, uHeap, uWet, uDrift, uDrift2, uTime, uNight;

vec4 cell(vec2 g) { return texture2D(uNoise, (g + 0.5) / 256.0); }
float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5) / 256.0).b; }
// noise in three directions from one read: the green of the texture is its red, moved by (37, 17)
float n3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  vec2 rg = texture2D(uNoise, (i.xy + vec2(37.0, 17.0) * i.z + f.xy + 0.5) / 256.0).rg;
  return mix(rg.x, rg.y, f.z);
}
// each step is exactly twice as fine as the one before: with any other number a drift could not start again unseen
float fbm3(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++) { s += a * n2(p); p = p * 2.0 + vec2(13.7, 7.1); a *= 0.5; } return s / 0.875; }
float fbm5(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n2(p); p = p * 2.0 + vec2(13.7, 7.1); a *= 0.5; } return s / 0.96875; }
// the same five sizes, the three coarse ones and the two fine ones apart, for where the fine ones have to be left out
vec2 fbm32(vec2 p) { float a = 0.5; vec2 s = vec2(0.0); for (int i = 0; i < 5; i++) { s += a * n2(p) * (i < 3 ? vec2(1.0, 0.0) : vec2(0.0, 1.0)); p = p * 2.0 + vec2(13.7, 7.1); a *= 0.5; } return s; }

// a smooth curve through the five colours of the sky: straight pieces would show as bands on a large display
float kern(float x) { x = abs(x); return x < 1.0 ? (1.5 * x - 2.5) * x * x + 1.0 : x < 2.0 ? ((-0.5 * x + 2.5) * x - 4.0) * x + 2.0 : 0.0; }
vec3 ramp(float u) {
  vec3 c = (2.0 * uSky[0] - uSky[1]) * kern(u + 1.0) + (2.0 * uSky[4] - uSky[3]) * kern(u - 5.0);
  for (int i = 0; i < 5; i++) c += uSky[i] * kern(u - float(i));
  return max(c, 0.0);
}
// the clear air at a height (the sine of it), and the light the sun leaves along the horizon: most of it on the sun's side
vec3 airAt(float up, float lobe) {
  vec3 col = ramp(4.0 * pow(min(up / 0.82, 1.0), 0.75));
  col = mix(col, mix(uGlow, vec3(1.0, 0.93, 0.7), 0.35), uGlowLook.x * 0.42 * lobe * exp(-up / (uGlowLook.y * 2.6)));
  return mix(col, uGlow, min(1.0, uGlowLook.x * mix(0.3, 1.0, lobe) * exp(-up / uGlowLook.y)));
}

// The earth is round, which is why a layer of cloud comes down to the horizon and does not run on above it for
// ever. Its radius in heights of the cloud base, and how far along a line of sight (the sine of its height is s) a
// height is reached.
const float EARTH = 4200.0;
float shell(float s, float h) { return (2.0 * EARTH * h + h * h) / (EARTH * s + sqrt(EARTH * EARTH * s * s + 2.0 * EARTH * h + h * h)); }
// from the camera's directions to east and north
vec2 world(vec2 p) { return vec2(p.x * uTurn.x + p.y * uTurn.y, p.y * uTurn.x - p.x * uTurn.y); }

// One look at a field of baked noise (noise.js says what each is, and why the smoothing between its pixels is done
// here and not by the graphics card). A place is counted in the field's own pixels, and it repeats after 256.
float baked(vec2 p, vec2 field) {
  vec2 i = floor(p), f = p - i;
  vec4 s = texture2D(uShape, (mod(i, 256.0) + field + 0.5) / vec2(1024.0, 512.0));
  return mix(mix(s.r, s.g, f.x), mix(s.b, s.a, f.x), f.y);
}
const vec2 HEAPS = vec2(0.0, 0.0), EDGES = vec2(256.0, 0.0);

// The low deck: heap clouds. A field says where they stand and how strongly. Where it is stronger than the sky's
// share of cloud asks for, there is cloud from the level of the bases up, and the stronger the field the higher:
// so a heap is widest at its flat base and rounds off towards its top, and a large one is a tall one. How far
// inside the cloud a place is (above nought: inside), from the field there (a), the strength a heap needs (th) and
// the height in the deck (y: 0 at the bases, 1 at the top of the tallest).
const float RISE = 0.42, MID = 3.2, HIGH = 7.0, STRIDE = 0.0019;
float inside(float a, float th, float y) { return a - th - RISE * y * y + min(y, 0.0) * 4.0; }

const vec2 FLOCK = vec2(512.0, 0.0);
// How much of the way from one look at a cloud to the next lies in it, taking its edge to run straight between the
// two (a and b: how far inside each look is, counted in widths of the edge).
float share(float a, float b) {
  float lo = min(a, b), hi = max(a, b), c0 = clamp(lo, 0.0, 1.0), c1 = clamp(hi, 0.0, 1.0);
  return (0.5 * (c1 * c1 - c0 * c0) + max(hi - 1.0, 0.0) - max(lo - 1.0, 0.0)) / max(hi - lo, 0.0001);
}

// Stars. They are fixed to their own sky, which is cut into the six sides of a box around the viewer, each side
// into squares, and most squares hold one star: few of them bright. More of them along the band of the Milky Way.
vec3 starsAt(vec3 d) {
  vec3 s = vec3(dot(d, uStarX), dot(d, uStarY), dot(d, uStarZ)), m = abs(s);
  vec3 u = m.x > m.y && m.x > m.z ? s.yzx : m.y > m.z ? s.zxy : s;
  float side = (m.x > m.y && m.x > m.z ? 0.0 : m.y > m.z ? 2.0 : 4.0) + step(0.0, u.z);
  vec2 g = floor((u.xy / abs(u.z) * 0.5 + 0.5) * 34.0);
  vec4 h = cell(g + side * vec2(37.0, 91.0));
  // a star keeps away from the edge of its square, so that none is cut in two
  vec3 star = normalize(vec3((g + 0.2 + 0.6 * h.rg) / 34.0 * 2.0 - 1.0, sign(u.z)));
  float far = length(normalize(u) - star) * uRes.y / (2.0 * uTan.y);
  float band = exp(-pow(dot(s, vec3(-0.8676, -0.1981, 0.4560)) / 0.24, 2.0));
  float big = pow(h.b, 9.0), r = max((0.5 + 1.1 * big) * uUnit, 0.8);
  float twinkle = 0.82 + 0.18 * sin(uTime.x * (0.4 + 1.4 * h.a) + h.a * 50.0);
  vec3 tint = mix(vec3(0.74, 0.84, 1.0), vec3(1.0, 0.88, 0.74), h.g * h.g);
  vec3 lights = tint * (smoothstep(r, r * 0.3, far) + exp(-far / (r * 1.7)) * 0.7 * big) * (0.1 + 0.25 * h.r * h.r + 0.9 * big) * (1.0 + 0.5 * band) * twinkle * step(mix(0.58, 0.08, band), h.a);
  // and the band itself: the light of stars too far and too many to be seen one by one
  return lights + vec3(0.5, 0.58, 0.8) * band * (0.2 + 0.55 * n3(s * 5.0) + 0.55 * n3(s * 13.0 + 7.0)) * 0.12;
}

// A closed sky and its weather read the plain noise and nothing else. One look at it brings four numbers that know
// nothing of each other (its green is its red from somewhere else).
// A computer without a graphics card places such a look to a 256th of a square of the noise, which shows as a weave
// where a square is hundreds of pixels wide. So every pixel looks a hair off its place (by shake, a 256th of a
// square at most, never the same for two pixels side by side), and the weave becomes a grain too fine to see.
vec4 n4(vec2 p, vec2 shake) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5 + shake) / 256.0); }

// The underside of a sheet of cloud at a place on it (q, in the measure of a closed sky's drift), where a pixel is
// grain long. Seven sizes of noise, each half the one before and none finer than a pixel can show: so the sheet
// has as much to look at overhead as far off, and the look ends early where it is far. Every second size is turned
// (by an angle whose sine and cosine are tenths, as every number here that scales the place is a tenth: the drift
// starts again at 2560). What it hands back: where the sheet is heavy and where light, in its largest size (x);
// its pillows, least along the lanes between them (y); what frays a pillow and makes it soft (z); and an
// unevenness that knows nothing of the others (w).
vec4 underside(vec2 q, float grain, vec2 shake) {
  vec2 pa = q * vec2(2.0, 2.5), pb = mat2(0.8, 0.6, -0.6, 0.8) * (q * vec2(4.0, 5.0)), warp = vec2(0.0);
  vec4 sum = vec4(0.0);
  float size = 0.4, amp = 0.5, fine = 0.5;
  for (int i = 0; i < 7; i++) {
    float seen = smoothstep(1.2, 3.2, size / grain);
    if (seen <= 0.0) break;
    vec4 n = n4(pa + warp + float(i) * vec2(13.7, 7.1), shake);
    float pillow = (2.0 * n.b - 1.0) * (2.0 * n.b - 1.0) - 0.16;
    sum += seen * vec4(i == 0 ? n.b - 0.5 : 0.0, i == 1 ? 0.55 * pillow : i == 2 ? 0.45 * pillow : 0.0, i > 2 ? fine * (n.b - 0.5) : 0.0, amp * (n.a - 0.5));
    // each size pulls the next one about a little, which is what keeps the squares of the noise out of sight
    warp = (n.rg - 0.5) * 0.9;
    vec2 was = pa; pa = pb; pb = was * 4.0; size *= 0.5; amp *= 0.5; fine *= i > 2 ? 0.6 : 1.0;
  }
  return sum;
}

void main() {
  vec2 s = (gl_FragCoord.xy / uRes * 2.0 - 1.0) * uTan;
  vec3 d = normalize(vec3(s.x, uCam.x + s.y * uCam.y, uCam.y - s.y * uCam.x));
  float up = max(d.y, 0.0);
  vec2 flatWay = normalize(d.xz), compass = world(flatWay);
  // everything far away sinks into the haze over the horizon, which is what keeps the bottom of the picture calm
  float near = smoothstep(0.02, 0.24, d.y);

  // the land: two lines of far hills, the further one paler. They are what the sun sets behind.
  float ridge = 0.0034 + 0.0044 * (n2(compass * 5.0 + 20.0) - 0.5) + 0.0016 * (n2(compass * 19.0 + 3.0) - 0.5);
  float fore = -0.0125 + 0.007 * (n2(compass * 9.0 + 50.0) - 0.5);
  float land = smoothstep(ridge + 0.0011, ridge - 0.0011, d.y), nearer = smoothstep(fore + 0.0011, fore - 0.0011, d.y);

  // the clear air, and the sun's glare in it
  float lobe = exp((dot(flatWay, uSunFlat) - 1.0) * 2.6);
  vec3 col = airAt(up, lobe);
  vec3 fromSun = d - uSun.xyz * dot(d, uSun.xyz);
  float away = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSun.xyz))), shine = uSun.w * (1.0 - land);
  col += uSunCol * shine * uSunLook.z * (exp(-away * 13.0) * 0.3 + exp(-away * 4.2) * 0.11 + exp(-away * 1.6) * 0.08) * (1.0 - col);
  // A low sun is looked at through all the air there is, and what that air scatters stands around it as a bloom:
  // widest along the horizon, hot in the middle while the sun is still a few degrees up, and red with it at the end.
  float lowSun = uGlowLook.z * uSunLook.w * (1.0 - land), hot = smoothstep(-0.01, 0.045, uSun.y);
  float wide = sqrt(dot(fromSun, fromSun) + fromSun.y * fromSun.y * 1.6 * (1.0 - hot)) + step(dot(d, uSun.xyz), 0.0) * 9.0;
  col += mix(uSunCol, vec3(1.0, 0.86, 0.56), 0.45) * lowSun * (exp(-wide * 20.0) * 0.3 + exp(-wide * 9.0) * (0.42 + 0.3 * hot) + exp(-wide * 3.4) * 0.26) * (1.0 - col);
  vec3 air = col;

  if (uNight.x > 0.01) col += starsAt(d) * uNight.x * smoothstep(0.01, 0.3, d.y);

  // where this pixel meets a layer overhead, east and north: the camera turns, the clouds stay where they are
  vec2 P = world(d.xz / max(d.y, 0.02));
  float toLight = max(dot(d, uLight.xyz), 0.0);

  // thin cloud far up: banks of fine strands, combed one way and pulled about by slower noise
  float wisp = 0.0;
  if (uCloud.z > 0.01) {
    // it lies seven times as high as the bases of the heaps, and on the round earth too, so that it runs down
    // towards the horizon and does not end in mid air
    float th = shell(up, HIGH);
    // Its strands are combed across the camera's own directions, not across east and north: seen along their
    // length they would stand in the middle of the picture as a pale beam, whichever way they were combed in the
    // world, at some hour of every day. So this one layer turns with the camera, about the viewer, as slowly
    // as the camera does.
    vec2 q = mat2(0.92, -0.39, 0.39, 0.92) * (d.xz * th * (0.5 / HIGH)) * vec2(0.34, 1.25) + uDrift.zw;
    // Where there is any: the strands come in banks with open sky between, and none runs straight.
    float bank = fbm3(q * vec2(2.2, 1.0) + 4.0);
    q += (vec2(bank, n2(q * 0.55 + 19.0)) - 0.5) * vec2(1.6, 0.7);
    // and pushed sideways by noise that changes quickly along a strand, so that each curls as it goes
    q.y += (n2(q * vec2(4.0, 0.6) + 31.0) - 0.5) * 0.26;
    // its finest strands are left out low down, where they would be finer than a pixel
    vec2 sizes = fbm32(q * vec2(1.5, 3.0)); float fine = near, f = (sizes.x + sizes.y * 2.5 * fine) / (0.875 + 0.234375 * fine);
    wisp = smoothstep(0.5, 0.82, f) * smoothstep(0.52 - 0.2 * uCloud.z, 0.7 - 0.2 * uCloud.z, bank) * (0.3 + 0.6 * uCloud.z) * smoothstep(0.035, 0.13, d.y);
    vec3 c = mix(uHighShade, uHighLit, 0.55 + 0.45 * smoothstep(0.5, 0.8, f)) + uSunCol * shine * exp(-away * 3.0) * 0.25;
    // the haze lies low: of a long way to something this high, little leads through it
    col = mix(col, c, wisp * 0.8 * exp(-th * 0.1 / uHeap.w));
  }

  // thin cloud does not hide the sun: it is painted after it. A disc with a small bright ring of air around it,
  // squeezed flat by the air when it is low.
  float discAway = sqrt(dot(fromSun, fromSun) + fromSun.y * fromSun.y * uSunLook.y) + step(dot(d, uSun.xyz), 0.0) * 9.0;
  float disc = smoothstep(uSunLook.x, uSunLook.x * 0.86, discAway) * uSunLook.w * (1.0 - land);
  col += uSunDisc * (exp(-away * 70.0) * 0.8 + exp(-away * 26.0) * 0.3) * uSunLook.z * uSunLook.w * (1.0 - land) * (1.0 - 0.25 * wisp) * (1.0 - col);
  // its edge is a little darker than its middle, which is what makes it a ball and not a coin
  col = mix(col, mix(uSunDisc, vec3(1.0, 0.97, 0.9), 0.5 * (1.0 - discAway / uSunLook.x)), disc * (1.0 - 0.2 * wisp) * (1.0 - 0.75 * hot * uGlowLook.z));
  // a few degrees up it is still too bright to be looked at: its edge is lost in its own light
  col += mix(uSunDisc, vec3(1.0, 0.98, 0.92), 0.6 * hot) * lowSun * (exp(-wide * 30.0) * (0.3 + 1.1 * hot)) * (1.0 - 0.25 * wisp) * (1.0 - col);
  // high in the sky it is too bright to have an edge at all
  col += uSunDisc * exp(-away * 55.0) * 1.4 * smoothstep(0.55, 1.0, uSunLook.z) * uSunLook.w * (1.0 - land) * (1.0 - 0.25 * wisp);

  // The low deck is so many times the height of its bases deep, and a heap needs this strength of its field (a sky
  // with few heaps is given a little more of them than it asks for, or the far field would be empty). Low in the
  // picture, where the heaps are far, it needs a little less, so that the far field is full; higher up there are
  // fewer: that part belongs to the trails. And where a low sun stands they part, so that it is seen going down.
  float tall = 0.5 + 0.9 * uHeap.z, strong = uHeap.y - 0.05 * smoothstep(0.5, 0.15, uCloud.x);
  float need = strong - 0.04 * smoothstep(0.24, 0.06, d.y) + 0.25 * smoothstep(0.32, 0.8, d.y) + 0.22 * uGlowLook.z * smoothstep(0.972, 0.998, dot(flatWay, uSunFlat)) * smoothstep(0.2, 0.07, d.y);
  // and fewer where the words of the face stand, to either side above the foot of the picture
  need += 0.045 * smoothstep(0.1, 0.5, abs(s.x / uTan.x)) * smoothstep(0.36, 0.24, d.y) * smoothstep(0.06, 0.14, d.y);
  // By night the heaps of the day have spread and run together: fewer shapes, and larger ones, low in the sky.
  need -= 0.07 * uNight.w * smoothstep(0.5, 0.2, d.y);
  float lay = uHeap.x * 8.0; vec2 slid = uDrift.xy * 8.0;

  // heap cloud in front of the moon: asked once for the middle of its face, so that the whole face is veiled alike
  // and a cloud's edge never cuts it into what looks like another phase
  float veil = 0.0;
  if (uCloud.x > 0.05 && uMoonLook.y > 0.01) {
    vec2 m = world(uMoon.xz) * lay;
    float h = max(uMoon.y, 0.02);
    // (the heaps of the night, which have spread: as below)
    float spread = strong - 0.07 * uNight.w * smoothstep(0.5, 0.2, h);
    veil = smoothstep(-0.04, 0.1, max(inside(baked(m * shell(h, 1.0 + 0.2 * tall) + slid, HEAPS), spread, 0.2), inside(baked(m * shell(h, 1.0 + 0.5 * tall) + slid, HEAPS), spread, 0.5))) * smoothstep(0.05, 0.12, uCloud.x);
  }

  float alpha = 0.0, tone = 0.0, ripple = 0.0;
  // The middle deck: a flock of small round cloudlets, three times as high as the bases of the heaps. It comes in
  // patches with a sky that is about half cloud, and never under a closed one. It is asked for at its underside,
  // its middle and its top: a cloudlet is a lens, so that far away, where it is seen from the side, it still has a
  // height and stands in front of the gap behind it.
  float sheets = smoothstep(0.26, 0.62, uCloud.x) * (1.0 - uCloud.y);
  if (sheets > 0.01 && d.y > 0.22) {
    float tm = shell(d.y, MID);
    vec2 u = world(d.xz) * 0.42 * tm + uDrift2.xy, lift = world(d.xz) * (0.42 * 0.03 / sqrt(d.y * d.y + 2.0 * MID / EARTH));
    // How long a pixel is on the deck, in heights of the heaps' bases. Where a cloudlet is finer than that, the
    // flock is left out: what it comes to together there is a flat lid, which reads as a sheet of glass.
    float grainy = tm * 1.06 / (uRes.y * d.y), seen1 = smoothstep(0.1, 0.04, grainy);
    float patch = baked(u * 36.0 + 60.0, HEAPS);
    vec3 f = vec3(baked((u - lift) * 190.0, FLOCK), baked(u * 190.0, FLOCK), baked((u + lift) * 190.0, FLOCK));
    // the field that frays the heaps, much finer, tears the edges: without it each cloudlet would be a clean ball
    float fray = (baked(u * 300.0 + 31.0, EDGES) - 0.5) * 1.1 + (baked(u * 760.0 + 11.0, EDGES) - 0.5) * 0.5;
    // Inside a patch the cloudlets stand close, towards its edge only the tallest are left, and outside it none.
    // Far off, where a patch would be seen from the side as a flat streak, there are fewer and then none. And
    // fewer in the middle of the picture, which belongs to the trails.
    vec2 mid = s / uTan;
    float needs = 1.05 - clamp((patch - mix(0.74, 0.6, sheets)) * 18.0, 0.0, 0.85) + 0.6 * smoothstep(0.46, 0.28, d.y)
      + 0.45 * smoothstep(0.8, 0.3, abs(mid.x)) * smoothstep(0.75, 0.3, abs(mid.y - 0.05));
    vec3 m = (mix(vec3(0.3), f * 0.72 + fray * 0.62 + 0.1, seen1) - needs - vec3(0.15, 0.0, 0.15)) / (0.34 + 0.3 * smoothstep(0.38, 0.24, d.y));
    float part = 1.0 - exp(-(share(m.x, m.y) + share(m.y, m.z)) * 0.6 / max(d.y, 0.2));
    if (part > 0.002) {
      // The deck's lamp is worked out here, from the sun and the moon: the lamp the heaps are given goes from one
      // to the other in a single step, which this thin cloud would show.
      float moony = smoothstep(-0.1, -0.2, uSun.y), moonUp = smoothstep(-0.02, 0.06, uMoon.y);
      vec3 lamp = mix(vec3(world(uSunFlat) * sqrt(1.0 - uSun.y * uSun.y), uSun.y), vec3(world(uMoon.xz) * moonUp, mix(1.0, uMoon.y, moonUp)), moony);
      // seen from below a cloudlet is bright where it is thin and grey in its middle, and brighter on the side
      // the light comes from; when the light comes from under the deck it is the other way about
      float thick = clamp(m.y * 0.4, 0.0, 1.0), from = smoothstep(-0.03, 0.1, lamp.z);
      float lit = clamp(mix(0.55 + 0.45 * thick, 1.0 - 0.7 * thick, from) + ((f.y - baked(u * 190.0 + lamp.xy * (3.5 / (0.5 + length(lamp.xy))), FLOCK)) * (1.5 + 1.5 * from) + fray * 0.25) * seen1, 0.0, 1.0);
      // At night the deck is all but lost in the dark, and what shows of it is what the moon lights: most beside
      // the moon, where its light comes through the cloudlets.
      float moonlit = uNight.y * pow(max(dot(d, uMoon.xyz), 0.0), 6.0);
      lit = mix(lit, 0.3 + 0.3 * lit + 0.4 * moonlit, uNight.w);
      part *= mix(1.0, 0.3 + 0.6 * moonlit, uNight.w);
      // its shade is the grey of low cloud by day, and paler than that when the sun is low and under it
      vec3 c = mix(mix(uLowShade, uHighShade, 0.2 + 0.45 * smoothstep(0.3, 0.0, uSun.y)), mix(uLowLit, uHighLit, 0.55), lit) + uSunCol * shine * exp(-away * 3.0) * 0.3;
      // the haze lies under the heaps: what is far above it is seen through less of it
      float seen = exp(-tm * 0.36 / uHeap.w);
      // where only the tips of the tallest would be left, they are specks: there the flock thins out to nothing
      part *= smoothstep(0.0, 0.4, sheets) * (0.5 + 0.5 * seen) * seen1 * smoothstep(0.22, 0.42, d.y) * smoothstep(0.95, 0.7, needs);
      col = mix(col, mix(air, c, seen), part); alpha = part * 0.7; tone = lit; ripple = part;
    }
  }
  // a closed sky: one sheet with no gaps, seen from below, in rolls that get closer and paler towards the horizon
  if (uCloud.y > 0.01) {
    // What kind of closed sky: thin and flat when it drizzles, heavy when it rains, hung with bellies in a storm,
    // even and pale when it snows.
    float drizzle = smoothstep(0.1, 0.3, uWet.x) * smoothstep(0.62, 0.4, uWet.x), pour = smoothstep(0.4, 0.62, uWet.x), storm = uWet.w, snowy = smoothstep(0.0, 0.35, uWet.y);
    float sy = max(d.y, 0.004), level = 1.0 - 0.3 * drizzle - 0.15 * pour, t = shell(sy, level), pixel = 2.0 * uTan.y / uRes.y * 0.42 / sy;
    vec2 over = world(d.xz) * 0.42, q = over * t + uDrift2.xy, bearing = world(normalize(d.xz));
    // slow swells, too large for the noise: where the sheet is heavy and where it is light
    vec2 w = q * 3.14159265;
    float swell = 0.5 * sin(w.x * 0.7 + w.y * 0.4 + 1.3 * sin(w.y * 0.5 - w.x * 0.3 + 2.0)) + 0.5 * sin(w.y * 0.9 - w.x * 0.5 + 1.1 * sin(w.x * 0.6 + w.y * 0.2 + 5.0));
    vec2 shake = (fract(vec2(dot(gl_FragCoord.xy, vec2(0.7548776662, 0.5698402910)), dot(gl_FragCoord.xy, vec2(0.3819660113, 0.2360679775)))) - 0.5) / 256.0;
    // (a flat sheet behind drizzle, rain or snow has nothing fine to show)
    vec4 under = underside(q, pixel * t * (1.0 + 3.0 * max(drizzle, snowy) + 2.0 * pour * (1.0 - storm)), shake);
    // a storm has a side where its rain falls and a side where one looks out from under it: twice round the horizon
    float rainward = 0.5 + 0.5 * (bearing.x * bearing.x - bearing.y * bearing.y), far = smoothstep(0.3, 0.05, d.y);
    // how thick the sheet is here: pillows with lanes between them, which stand open where the sheet is light and
    // are shut where it is heavy
    float shutness = 0.19 + 0.12 * drizzle + 0.25 * pour * (1.0 - storm) + 0.06 * storm + 0.3 * storm * rainward * far;
    float thick = (under.y + 0.16) * max(1.0 + (0.5 + 0.4 * storm) * swell + 1.3 * under.x, 0.3) + 0.7 * under.z + 0.25 * storm * max(swell, -0.3) + shutness;
    // the light that comes through along a lane, and how dark it is under a belly
    // (a lane far off is hidden behind the pillows this side of it)
    float seam = (1.0 - smoothstep(-0.02, 0.3, thick)) * smoothstep(0.06, 0.4, d.y), belly = smoothstep(0.1, 0.9, thick);
    tone = clamp(0.6 - thick * 0.9, 0.0, 1.0);
    vec3 mean = ramp(4.0 * pow(min(max(d.y, 0.0) / 0.82, 1.0), 0.75));
    float flatness = 1.0 - 0.6 * drizzle - 0.35 * pour * (1.0 - storm) - 0.65 * snowy - 0.5 * uWet.z;
    // By day the light comes through where the sheet is thin, most of it towards the sun, and a little of it still
    // does at dusk. By night a town lights the bellies from below, low down, and where the moon stands behind the
    // sheet its lanes are silver.
    float above = max(uNight.z, 0.3 * (1.0 - uNight.w)), below = uNight.w * (0.12 + 0.88 * exp(-d.y * (5.0 - 2.0 * max(pour, storm))));
    float awaySun = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSun.xyz))), awayMoon = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uMoon.xyz)));
    // far off under a storm, on the side away from its rain, one looks out from under it: a tear of pale light
    // where the sheet is thin there
    float tear = storm * (1.0 - rainward) * smoothstep(0.015, 0.05, d.y) * smoothstep(0.24, 0.1, d.y) * (1.0 - smoothstep(0.1, 0.42, thick));
    // under a belly it is darker the thicker the sheet, and never even
    float shade = belly * 0.6 + clamp(thick - 0.4, 0.0, 1.0) * 0.5 - (0.5 * under.z + 0.9 * under.w * belly);
    float lit = ((seam * 0.7 - shade + 0.12) * above - 0.8 * (seam * 0.7 - shade + 0.12) * below) * flatness * smoothstep(0.03, 0.36, d.y);
    vec3 sheet = mix(mix(mean, uLowShade, clamp(-lit, 0.0, 1.0)), uLowLit, clamp(lit, 0.0, 1.0));
    sheet = mix(sheet, mix(mean, uLowLit, 0.4 + 0.5 * above) + vec3(0.01, 0.03, 0.07) * uNight.w, tear * 0.8);
    float moonUp = uMoonLook.y / ((1.0 - 0.96 * uCloud.y) * (1.0 - 0.45 * uNight.z)), full = 0.5 - 0.5 * cos(6.2832 * uMoon.w);
    float thin = 1.0 - 0.35 * drizzle - 0.9 * pour - 0.75 * snowy;
    // and where the sun stands behind it, the sheet is a soft bright patch
    sheet += uSunCol * uSunLook.w / (1.0 - 0.96 * uCloud.y) * (0.3 + 0.7 * thin) * exp(-awaySun * 3.5) * 0.3 * (1.0 - sheet);
    sheet += vec3(0.56, 0.62, 0.78) * moonUp * full * uNight.w * thin * (exp(-awayMoon * 3.2) * (0.1 + 0.55 * seam * flatness) + exp(-awayMoon * 9.0) * 0.22 * (1.0 - 0.6 * belly * flatness) + exp(-awayMoon * 1.1) * (0.05 + 0.12 * drizzle)) * (1.0 - sheet);
    // Ragged cloud under the sheet when it rains: half as high, so twice as near and twice as quick across the
    // picture. Its shapes are its own; what frays them is borrowed from the sheet.
    if (pour + storm > 0.01) {
      float t2 = shell(sy, 0.5 * level);
      float shred = smoothstep(0.0, 0.22, (fbm3((over * t2 + uDrift2.xy) * 2.0 + 40.0) - 0.5) * 1.7 + under.z * 0.6 + under.w * 0.4 - 0.12) * max(pour, storm) * smoothstep(0.03, 0.1, d.y) * exp(-t2 * 0.12) * 0.8;
      vec3 scud = mix(mean, uLowShade, (0.55 + 0.35 * shred) * above + 0.2 * (1.0 - below)) + (uLowLit - mean) * below * 0.9;
      sheet = mix(sheet, scud, shred); tone *= 1.0 - shred;
    }
    // a closed sky is brightest low down, where one looks out under it, and has no shapes left at the horizon
    // (but under a storm the only light low down is the tear)
    vec3 foot = mix(uSky[0], uLowLit, 0.5 - 0.3 * storm);
    sheet = mix(sheet, foot, smoothstep(0.24, 0.02, d.y) * 0.6);
    sheet = mix(sheet, foot, smoothstep(0.07, 0.015, d.y));
    float shut = uCloud.y * smoothstep(-0.01, 0.03, d.y);
    col = mix(col, sheet, shut); alpha = 1.0 - (1.0 - alpha) * (1.0 - shut);
  }

  // Heap clouds: the line of sight is followed through their deck, from the level of the bases to the top, and
  // what it meets is added up as vapour is: thin where it only grazes a cloud, solid where it goes deep. Each
  // place it looks at is lit by asking the same field a little way towards the light.
  if (uCloud.x > 0.05 && d.y > 0.003) {
    float t0 = shell(d.y, 1.0), t1 = min(shell(d.y, 1.0 + tall), t0 + 34.0);
    if (t0 < 56.0) {
      // What frays the edges and gives a heap its lobes is not asked for at every step: so fine a thing cannot be
      // followed along a line of sight that lies for miles in the deck, and would come out as stripes. It is read
      // once, from where the pixel looks (the bearing, and the height stretched so that a bump is as tall as it
      // is wide), at two sizes that follow the distance, so that a lobe is as large on a far heap as on a near one.
      vec2 look = vec2(atan(compass.x, compass.y), 0.5 * log((1.0 + d.y) / (1.0 - d.y))) * 40.7437;
      float size = log2(clamp(1.3 * t0, 1.0, 256.0)), n = exp2(floor(size)), finer = size - floor(size);
      // the same a little way towards the light, as it lies in the picture: where a lobe faces it, it is bright
      vec3 lean = uLight.xyz - d * dot(uLight.xyz, d), across = normalize(vec3(d.z, 0.0, -d.x));
      vec2 lit2 = vec2(dot(lean, across), dot(lean, cross(d, across))) / (length(lean) + 0.001) * 3.0;
      // and the lobes well up through a heap with time, slowly
      vec2 at1 = look * n + vec2(37.0, 37.0 - uTime.y * n), at2 = look * n * 2.0 + vec2(37.0, 37.0 - uTime.y * 2.0 * n);
      vec2 e1 = vec2(baked(at1, EDGES), baked(at1 + lit2, EDGES)), e2 = vec2(baked(at2, EDGES), baked(at2 + lit2, EDGES));
      vec2 e = (mix(e1, e2, finer) - 0.5) / sqrt(1.0 - 2.0 * finer * (1.0 - finer));
      float wisp1 = baked(look * n * 8.0 + 11.0, EDGES), wisp2 = baked(look * n * 16.0 + 11.0, EDGES);
      float fray = e.x * 0.3 + (mix(wisp1, wisp2, finer) - 0.5) / sqrt(1.0 - 2.0 * finer * (1.0 - finer)) * 0.08, relief = e.x - e.y;
      // and towards where the sun is, also once it is down and the clouds have the moon for a light: its last
      // light still comes up from under them
      vec3 sunLean = uSun.xyz - d * dot(uSun.xyz, d);
      vec2 sun2 = vec2(dot(sunLean, across), dot(sunLean, cross(d, across))) / (length(sunLean) + 0.001) * 3.0;
      float sunward = mix(e1.x - baked(at1 + sun2, EDGES), e2.x - baked(at2 + sun2, EDGES), finer) / sqrt(1.0 - 2.0 * finer * (1.0 - finer));

      float curve = (1.0 - d.y * d.y) / (2.0 * EARTH);
      vec2 way = world(d.xz) * lay;
      // towards the light: so far on the field, and so far up in the deck
      vec3 lamp = vec3(uLightLay * lay, uLight.y / tall) * 0.26;
      // The looks are taken at distances that are the same for every pixel (STRIDE times 1, 4, 9, 16 and so on:
      // closer together near the viewer, where a heap is large in the picture), after a first one where the line
      // of sight enters the deck. If each pixel spaced its own, a far heap would be met at other places on
      // every row of the picture, and come out in stripes.
      float k = ceil(sqrt(t0 / STRIDE)), t = t0, tWas = t0;
      float clear = 1.0, light = 0.0, far = 0.0, high = 0.0, deep = 0.0, through = 0.0, mWas = -1.0, lWas = 0.0;
      for (int i = 0; i < 34; i++) {
        float y = (d.y * t + curve * t * t - 1.0) / tall, dt = t - tWas;
        vec2 q = way * t + slid;
        float m = inside(baked(q, HEAPS), need, y) + fray;
        float lit = inside(baked(q + lamp.xy, HEAPS), need, y + lamp.z);
        // how much of the light gets here
        float l = 1.0 - smoothstep(-0.05, 0.3, lit);
        // an edge is as soft as a step is long, or the steps would show as terraces
        float soft = 0.03 + 0.012 * dt;
        // the share of this step that lies in cloud, taking the edge to run straight between two looks
        float u0 = min(mWas, m) / soft, u1 = max(mWas, m) / soft, c0 = clamp(u0, 0.0, 1.0), c1 = clamp(u1, 0.0, 1.0);
        float full = (0.5 * (c1 * c1 - c0 * c0) + max(u1 - 1.0, 0.0) - max(u0 - 1.0, 0.0)) / max(u1 - u0, 0.0001);
        // the underside of a heap is not cut off flat: it thins out over the lowest part of the deck
        float thick = full * 26.0 / (1.0 + 0.5 * dt) * dt * smoothstep(-0.02, 0.16, y - 0.5 * dt * d.y / tall), part = clear * (1.0 - exp(-thick));
        // Where in the step what is seen of it lies: from where the line of sight goes into the cloud, and the
        // thicker the cloud, the nearer to that. Light and distance are taken from there, or they would change
        // with where the looks happen to fall.
        float cut = clamp(mWas / (mWas - m), 0.0, 1.0), from = mWas < 0.0 ? (m > 0.0 ? cut : 1.0) : 0.0, to = m < 0.0 ? (mWas > 0.0 ? cut : from) : 1.0;
        float at = from + (to - from) * 0.5 / (1.0 + 0.5 * thick);
        light += part * mix(lWas, l, at); far += part * (t - dt * (1.0 - at)); high += part * (y - dt * d.y / tall * (1.0 - at)); deep += part * max(mix(mWas, m, at), 0.0);
        clear -= part; through += thick; mWas = m; lWas = l;
        if (t > t1 || clear < 0.015) break;
        tWas = t; t = STRIDE * k * k; k += 1.0;
      }
      float part = 1.0 - clear;
      if (part > 0.002) {
        far /= part; high = clamp(high / part, 0.0, 1.0);
        // the light that gets to what is seen: less in the creases between the lobes, more where a lobe faces it
        float direct = clamp(light / part * (0.8 + 0.4 * e.x) + relief * 1.2, 0.0, 1.0);
        // and the light of the whole sky, of which the top of a heap gets most. At the ends of the day that is
        // the blue of the sky overhead, which is in the shade already and not in the light.
        float dusk = smoothstep(0.12, -0.03, uSun.y) * smoothstep(-0.3, -0.16, uSun.y);
        float lit = clamp(0.75 * direct + (0.2 + 0.25 * high) * (1.0 - dusk), 0.0, 1.0);
        // Once the sun is down the heaps are the first to lose it: they stand in the shadow of the earth while
        // the sky behind them is still bright. What light they keep is the glow of the horizon, on their bases
        // and on the flanks that face it, and less of it the further the sun goes down.
        float under = max(0.0, 1.0 - 2.0 * high), thin = 1.0 - 0.8 * smoothstep(0.02, 0.24, deep / part);
        // (The lamp of the clouds goes from the sun to the moon in one step, when the sun is seven degrees down:
        // by then nothing is left of the sun's light here, and the moon's only begins.)
        float gone = smoothstep(0.035, -0.07, uSun.y), facing = (0.3 + 0.7 * lobe) * (0.25 + 0.75 * under);
        lit *= mix(1.0, facing * smoothstep(-0.12, -0.06, uSun.y) + smoothstep(-0.125, -0.2, uSun.y), gone);
        gone *= smoothstep(-0.3, -0.16, uSun.y);
        vec3 shade = uLowShade * (0.86 + 0.2 * high + 0.12 * dusk * high) * (1.0 - 0.14 * gone);
        // what is in shade still takes the glow of the horizon, most from below
        shade += uGlow * uGlowLook.x * (0.4 + 0.6 * lobe) * (1.0 - 0.6 * high) * (0.22 - 0.12 * gone) * (1.0 - shade);
        // under a closed sky the heaps are the dark scud below it
        vec3 heapCol = mix(shade, uLowLit, lit * (1.0 - 0.6 * uCloud.y));
        // With the sun at the horizon its light comes up from under the clouds: where they are thin and face it,
        // their undersides glow, and their cores and their tops are left in shade.
        heapCol = mix(heapCol, mix(uGlow, vec3(1.0, 0.64, 0.56), 0.34), smoothstep(-0.2, -0.08, uSun.y) * smoothstep(0.08, 0.0, uSun.y) * under * under * thin * (0.5 + 0.5 * lobe) * clamp(0.55 + 0.5 * e.x + 3.0 * sunward, 0.0, 1.3) * (1.0 - 0.45 * gone) * (1.0 - uCloud.y));
        // Where the line of sight only grazes a cloud that stands before the sun, the sun shines through. (The
        // walk ends once nothing can be seen through the cloud, at 4.2 or more: from there on this is nought.)
        heapCol += uSunCol * shine * pow(toLight, 6.0) * (max(exp(-through * 0.5) - 0.1225, 0.0) * 0.57 + (1.0 - part) * 0.3);
        // and so does the moon, more faintly; all the cloud around it is a little brighter for it
        float byMoon = uNight.y * pow(max(dot(d, uMoon.xyz), 0.0), 5.0);
        heapCol += vec3(0.62, 0.72, 1.0) * byMoon * (0.09 + max(exp(-through * 0.5) - 0.1225, 0.0) * 0.26 + (1.0 - part) * 0.12) * (1.0 - heapCol);
        // Far heaps go the colour of the air in front of them, and the furthest are lost in it. Their bases go
        // first: the haze lies under the clouds, and a line of sight to a base never leaves it.
        // And the haze is thickest along the foot of the picture, where words stand in front of the sky: what
        // is low there is pale and soft, whatever its distance.
        float seen = exp(-far / (uHeap.w * mix(0.8, 1.5, high))) * mix(0.58, 1.0, smoothstep(0.04, 0.3, d.y));
        part *= smoothstep(54.0, 36.0, far) * smoothstep(0.05, 0.12, uCloud.x) * (1.0 - 0.45 * uCloud.y);
        col = mix(col, mix(mix(air, col, alpha), heapCol, seen), part);
        alpha = 1.0 - (1.0 - alpha) * (1.0 - part); tone = mix(tone, lit, part);
      }
    }
  }

  // The moon: NASA's map of the near side, lit from wherever the sun is. It is painted over the heaps, dimmed all
  // over by as much heap cloud as stands in front of its middle, with the light it throws into that cloud around
  // it. The cloudlets of the middle deck are thin, and only dim it where they are.
  if (uMoonLook.y > 0.01) {
    float facing = dot(d, uMoon.xyz); vec3 off = d - uMoon.xyz * facing;
    vec2 m = vec2(dot(off, uMoonX), dot(off, uMoonY)) / uMoonLook.x; float dm = length(m) + step(facing, 0.0) * 99.0;
    float full = (1.0 - cos(6.2832 * uMoon.w)) * 0.5, seen = uMoonLook.y * (1.0 - land) * (1.0 - 0.3 * wisp) * (1.0 - 0.4 * ripple) * (1.0 - uCloud.y);
    float halo = (exp(-max(dm - 1.0, 0.0) * mix(0.55, 0.3, veil)) * mix(0.26, 0.34, veil) + exp(-dm * 0.12) * 0.15) * smoothstep(0.0, 0.35, facing);
    col += vec3(0.62, 0.72, 1.0) * seen * (1.0 - uMoonLook.w) * (0.1 + 0.6 * full) * halo * (1.0 - 0.5 * alpha * (1.0 - veil)) * (1.0 - col);
    if (dm < 1.05) {
      float z = sqrt(max(0.0, 1.0 - dot(m, m))), ph = 6.2832 * uMoon.w;
      float lam = smoothstep(-0.03, 0.2, dot(vec3(m, z), vec3(sin(ph), 0.0, -cos(ph))));
      vec3 face = uMoonLook.z > 0.5 ? texture2D(uMoonTex, m * vec2(0.5, -0.5) + 0.5).rgb * 1.35 + 0.06 : vec3(0.8 - 0.22 * smoothstep(0.46, 0.6, fbm3(m * 2.2 + 5.0)));
      vec3 warm = mix(vec3(1.0, 0.74, 0.5), vec3(1.0, 0.985, 0.95), smoothstep(0.02, 0.3, uMoon.y));
      vec3 night = face * warm * (1.22 * lam * (0.82 + 0.18 * z)) + col * 0.8 * (1.0 - lam) + face * 0.03;
      vec3 day = air + (face * 0.9 + 0.1) * lam * (0.82 + 0.18 * z) * 0.62 * (1.0 - air);
      // behind cloud the face loses its seas and its edge, and keeps its light
      vec3 shown = mix(mix(night, day, uMoonLook.w), col + (vec3(0.86, 0.9, 1.0) - col) * lam * 0.7, veil * 0.85);
      col = mix(col, shown, smoothstep(1.05, mix(0.96, 0.7, veil), dm) * seen * (1.0 - 0.45 * veil));
    }
  }

  // what the painted sky hands on besides its colour: how much of what is far up (the trails, the aircraft) is hidden here
  float cover = alpha;
  // rain takes the distance away: a veil, and in it curtains that hang from the cloud, lean with the wind and bend
  // as they fall. What it does to the land is kept for when the land has been painted.
  vec4 rainOnLand = vec4(0.0); vec3 rainOnSky = col;
  if (uWet.x + uWet.y > 0.01) {
    float drizzle = smoothstep(0.1, 0.3, uWet.x) * smoothstep(0.62, 0.4, uWet.x), pour = smoothstep(0.4, 0.62, uWet.x), snowy = smoothstep(0.0, 0.35, uWet.y), e = max(d.y, 0.0);
    // A curtain stands at a bearing, which is turned a little with the height, more the higher, and now to one
    // side and now to the other: so it stays where it is while the camera turns, and no edge of it is straight.
    vec2 bearing = world(normalize(d.xz));
    float lean = 0.7 * e + 1.2 * e * e + 0.05 * sin(e * 21.0 + bearing.x * 4.0 + bearing.y * 7.0);
    vec2 at = vec2(bearing.x * cos(lean) - bearing.y * sin(lean), bearing.x * sin(lean) + bearing.y * cos(lean));
    vec3 p = vec3(at * 2.6 + uDrift2.zw, e * 2.4);
    float hang = 0.0, a = 0.5;
    // (only rain hangs in curtains: for drizzle and snow one look is enough, and is not used)
    for (int i = 0; i < 3; i++) { hang += a * n3(p); p = p * 2.0 + vec3(13.7, 7.1, 3.3); a *= 0.5; if (pour < 0.01) break; }
    hang /= 0.875;
    // a storm's rain falls on one side of it (the closed sky has the same side)
    float rainward = 0.5 + 0.5 * (bearing.x * bearing.x - bearing.y * bearing.y), heavy = mix(1.0, 0.3 + 1.1 * rainward, uWet.w);
    float curtain = smoothstep(0.4, 0.78, hang + 0.12 * (heavy - 1.0)) * smoothstep(0.26, 0.06, e - 0.3 * (hang - 0.5)) * pour;
    float low = smoothstep(0.3, 0.0, e), hung = clamp((0.6 * drizzle + pour * (0.3 + 0.7 * uWet.x) * mix(1.0, heavy, 0.5)) * (0.2 + 0.7 * low) + 0.4 * curtain + snowy * (0.15 + 0.6 * low), 0.0, 0.92);
    // by day a curtain is darker than the sky behind it; by night it is what a town's light catches
    vec3 foot = mix(uSky[0], uLowLit, 0.5 - 0.3 * uWet.w), veil = mix(foot, uSky[1], smoothstep(0.0, 0.14, e) * (1.0 - snowy));
    veil = mix(veil, uLowShade, (0.42 * curtain + 0.35 * uWet.w * rainward) * uNight.z) + (uLowLit - uSky[1]) * 0.22 * curtain * uNight.w * exp(-e * 5.0);
    col = mix(col, veil, hung); cover = max(cover, hung);
    rainOnLand = vec4(veil, hung); rainOnSky = col;
  }
  // The land along the foot of the picture, in the haze of the distance: the far hills take most of the colour of
  // the air over them, the nearer ones less, and both are lighter towards their tops.
  if (land > 0.0) {
    // under a closed sky the haze is the colour of the sky's foot
    vec3 low = mix(airAt(0.0, lobe), mix(uSky[0], uLowLit, 0.5), uCloud.y);
    vec3 hills = mix(low, uGround, 0.2 + 0.1 * smoothstep(ridge, ridge - 0.012, d.y));
    hills = mix(hills, mix(low, uGround, 0.4 + 0.16 * smoothstep(fore, fore - 0.03, d.y)), nearer);
    col = mix(col, hills, land); cover = max(cover, land);
  }
  // fog lies over everything: thickest low down, lightest where the day comes through from above, and never quite
  // even. The sun or the moon is a disc of light in it, with no edge. And the rain, which was hung before the land
  // was painted, hangs in front of the land too.
  col = mix(col, mix(rainOnSky, rainOnLand.rgb, land), rainOnLand.a);
  if (uWet.z > 0.01) {
    float bank = fbm3(vec2(s.x * 1.1, s.y * 2.4) + uDrift2.zw + 6.0);
    vec3 mist = mix(uLowShade, uLowLit, 0.5 + 0.3 * smoothstep(-0.1, 0.75, d.y) * uNight.z + 0.3 * smoothstep(0.5, -0.05, d.y) * uNight.w + (bank - 0.5) * 0.45);
    float thickness = uWet.z * clamp(0.94 + 0.12 * bank - 0.5 * smoothstep(0.06, 0.7, d.y), 0.0, 0.96);
    mist = mix(mist, dot(mist, vec3(0.3, 0.6, 0.1)) * mix(vec3(0.84, 0.99, 1.3), vec3(0.93, 1.0, 1.1), uNight.z), 0.75) * (1.0 + 0.1 * smoothstep(0.35, 0.02, d.y) * uNight.z);
    col = mix(col, mist, thickness); cover = max(cover, thickness);
    // Hills stand in it, one line behind the other: each shows at its top and sinks into the mist of the valley before
    // it, the far ones hardly there. Without them fog is an empty wall.
    for (int i = 0; i < 3; i++) {
      float k = float(i), top = 0.19 - 0.068 * k + (fbm5(compass * (2.6 + 1.5 * k) + 17.0 * k + 5.0) - 0.5) * (0.26 - 0.06 * k) + (n2(compass * (90.0 + 70.0 * k)) - 0.5) * 0.0012 * (k + 1.0);
      float under = top - d.y, there = smoothstep(-0.002, 0.018 - 0.006 * k, under) * exp(-max(under, 0.0) * (9.0 - k));
      col *= 1.0 - uWet.z * there * (0.075 + 0.065 * k) * vec3(1.2, 1.0, 0.76);
    }
    float sunAway = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSun.xyz))), moonAway = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uMoon.xyz)));
    float sunUp = uSunLook.w / (1.0 - 0.96 * uCloud.y), moonUp = uMoonLook.y / ((1.0 - 0.96 * uCloud.y) * (1.0 - 0.45 * uNight.z)) * (0.5 - 0.5 * cos(6.2832 * uMoon.w)) * uNight.w;
    col += uWet.z * (vec3(1.0, 0.98, 0.94) * sunUp * (smoothstep(uSunLook.x * 2.2, uSunLook.x * 0.6, sunAway) * 0.55 + exp(-sunAway * 9.0) * 0.3 + exp(-sunAway * 2.2) * 0.22 + exp(-sunAway * 1.1) * 0.3)
      + vec3(0.8, 0.86, 1.0) * moonUp * (smoothstep(uMoonLook.x * 2.0, uMoonLook.x * 0.6, moonAway) * 0.4 + exp(-moonAway * 9.0) * 0.2 + exp(-moonAway * 2.2) * 0.12)) * (1.0 - col);
  }
  // lightning is only ever a slow swell of light inside the cloud: most of it where the sheet is thin, a little all round
  float struck = length(world(d.xz) * shell(max(d.y, 0.004), 1.0) - uFlash.xy);
  col += uFlash.z * vec3(0.62, 0.72, 1.0) * ((0.45 + 0.9 * tone) * exp(-struck * 0.55) + 0.3 * exp(-struck * 0.18)) * alpha * (1.0 - col);

  vec4 grain = cell(gl_FragCoord.xy);
  gl_FragColor = vec4(col + (grain.b + grain.a - 1.0) / 255.0, cover);
}`
