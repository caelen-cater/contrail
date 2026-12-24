// The shader that paints the sky: the air and its light, stars, the moon, thin ice cloud far up, a middle deck of
// rippled cloudlets, heap clouds low down or a closed sky, the weather, and the land along the foot of the picture.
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
// 32 and is read at 8 pixels to the unit, why the middle deck's scales (15.2, 96, 170, and 36 with 48 for its
// turned rows, in pixels to a unit of a drift that starts again at 2560) are tenths, why the lobes move a whole
// pixel to a unit of their clock, and why fbm doubles exactly. Keep to it when adding a layer.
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
const vec2 HEAPS = vec2(0.0, 0.0), EDGES = vec2(256.0, 0.0), RIPPLES = vec2(512.0, 0.0);

// The low deck: heap clouds. A field says where they stand and how strongly. Where it is stronger than the sky's
// share of cloud asks for, there is cloud from the level of the bases up, and the stronger the field the higher:
// so a heap is widest at its flat base and rounds off towards its top, and a large one is a tall one. How far
// inside the cloud a place is (above nought: inside), from the field there (a), the strength a heap needs (th) and
// the height in the deck (y: 0 at the bases, 1 at the top of the tallest).
const float RISE = 0.42, MID = 3.2, HIGH = 7.0, STRIDE = 0.0019;
float inside(float a, float th, float y) { return a - th - RISE * y * y + min(y, 0.0) * 4.0; }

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
  vec3 air = col;

  if (uNight.x > 0.01) col += starsAt(d) * uNight.x * smoothstep(0.01, 0.3, d.y);

  // where this pixel meets a layer overhead, east and north: the camera turns, the clouds stay where they are
  vec2 P = world(d.xz / max(d.y, 0.02));
  float toLight = max(dot(d, uLight.xyz), 0.0);

  // thin cloud far up: long streaks, pulled about by slower noise
  float wisp = 0.0;
  if (uCloud.z > 0.01) {
    // it lies seven times as high as the bases of the heaps, and on the round earth too, so that it runs down
    // towards the horizon and does not end in mid air
    float th = shell(up, HIGH);
    vec2 q = mat2(0.92, -0.39, 0.39, 0.92) * (world(d.xz) * th * (0.5 / HIGH)) * vec2(0.34, 1.25) + uDrift.zw;
    q += (vec2(fbm3(q * 0.55 + 4.0), fbm3(q * 0.55 + 19.0)) - 0.5) * 0.9;
    // its finest strands are left out low down, where they would be finer than a pixel
    vec2 sizes = fbm32(q); float fine = near, f = (sizes.x + sizes.y * fine) / (0.875 + 0.09375 * fine);
    wisp = smoothstep(0.66 - 0.22 * uCloud.z, 0.92, f) * (0.3 + 0.6 * uCloud.z) * smoothstep(0.035, 0.13, d.y);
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
  col = mix(col, mix(uSunDisc, vec3(1.0, 0.97, 0.9), 0.5 * (1.0 - discAway / uSunLook.x)), disc * (1.0 - 0.2 * wisp));
  // high in the sky it is too bright to have an edge at all
  col += uSunDisc * exp(-away * 55.0) * 1.4 * smoothstep(0.55, 1.0, uSunLook.z) * uSunLook.w * (1.0 - land) * (1.0 - 0.25 * wisp);

  // The low deck is so many times the height of its bases deep, and a heap needs this strength of its field (a sky
  // with few heaps is given a little more of them than it asks for, or the far field would be empty). Low in the
  // picture, where the heaps are far, it needs a little less, so that the far field is full; higher up there are
  // fewer: that part belongs to the trails. And where a low sun stands they part, so that it is seen going down.
  float tall = 0.5 + 0.9 * uHeap.z, strong = uHeap.y - 0.05 * smoothstep(0.5, 0.15, uCloud.x);
  float need = strong - 0.04 * smoothstep(0.24, 0.06, d.y) + 0.25 * smoothstep(0.32, 0.8, d.y) + 0.22 * uGlowLook.z * smoothstep(0.972, 0.998, dot(flatWay, uSunFlat)) * smoothstep(0.2, 0.07, d.y);
  float lay = uHeap.x * 8.0; vec2 slid = uDrift.xy * 8.0;

  // heap cloud in front of the moon: asked once for the middle of its face, so that the whole face is veiled alike
  // and a cloud's edge never cuts it into what looks like another phase
  float veil = 0.0;
  if (uCloud.x > 0.05 && uMoonLook.y > 0.01) {
    vec2 m = world(uMoon.xz) * lay;
    float h = max(uMoon.y, 0.02);
    veil = smoothstep(-0.04, 0.1, max(inside(baked(m * shell(h, 1.0 + 0.2 * tall) + slid, HEAPS), strong, 0.2), inside(baked(m * shell(h, 1.0 + 0.5 * tall) + slid, HEAPS), strong, 0.5))) * smoothstep(0.05, 0.12, uCloud.x);
  }

  float alpha = 0.0, tone = 0.0, ripple = 0.0;
  // The middle deck: a thin sheet of small cloudlets in rows, three times as high as the bases of the heaps. It
  // comes in patches with a sky that is about half cloud, and never under a closed one. It is asked for at its
  // underside and at its top, so that far away a cloudlet has a height and is not a streak.
  float sheets = smoothstep(0.26, 0.62, uCloud.x) * (1.0 - uCloud.y);
  if (sheets > 0.01 && d.y > 0.004) {
    float tm = shell(d.y, MID);
    vec2 over = world(d.xz) * 0.42, u = over * tm + uDrift2.xy, u2 = over * shell(d.y, MID + 0.14) + uDrift2.xy;
    // How long a pixel is on the deck, in heights of the heaps' bases. Far away a row of cloudlets is finer than
    // that, and only what the rows come to together is left: a veil.
    float grainy = tm * 1.06 / (uRes.y * max(d.y, 0.01)), rowsSeen = smoothstep(0.15, 0.05, grainy), lumpsSeen = smoothstep(0.45, 0.12, grainy);
    float patch = baked(u * 15.2 + 60.0, HEAPS);
    vec2 row = vec2(baked(u * 96.0, RIPPLES), baked(u2 * 96.0, RIPPLES)), lump = vec2(baked(u * 170.0, EDGES), baked(u2 * 170.0, EDGES));
    // A second train of rows crosses the first, wider and turned. One train alone is as even as a fingerprint;
    // two make cloudlets of many sizes that run together here and stand apart there.
    row = 0.62 * row + 0.38 * vec2(baked(mat2(36.0, 48.0, -48.0, 36.0) * u + 77.0, RIPPLES), baked(mat2(36.0, 48.0, -48.0, 36.0) * u2 + 77.0, RIPPLES));
    vec2 f = 0.62 * mix(vec2(0.5), row, rowsSeen) + 0.38 * mix(vec2(0.5), lump, lumpsSeen);
    // inside a patch the cloudlets stand close, towards its edge they are few and small, and outside it there are none
    float needs = 0.76 - clamp((patch - mix(0.72, 0.52, sheets)) * 2.6, -0.3, 0.42) + 0.2 * smoothstep(0.45, 0.8, d.y);
    float m0 = f.x - needs, m1 = f.y - needs - 0.16;
    // how much of the way through the deck lies in cloud, taking the edge to run straight from underside to top
    float lo = min(m0, m1) / 0.17, hi = max(m0, m1) / 0.17, c0 = clamp(lo, 0.0, 1.0), c1 = clamp(hi, 0.0, 1.0);
    float full = (0.5 * (c1 * c1 - c0 * c0) + max(hi - 1.0, 0.0) - max(lo - 1.0, 0.0)) / max(hi - lo, 0.0001);
    float part = (1.0 - exp(-full * 1.5 / max(d.y, 0.08))) * smoothstep(0.0, 0.05, d.y);
    if (part > 0.002) {
      // a cloudlet is bright where it is thin and grey in its middle when the light is above it, and the other
      // way about when the light comes from under the deck
      float thick = clamp(m0 / 0.3, 0.0, 1.0), from = smoothstep(-0.03, 0.1, uLight.y);
      float lit = clamp(mix(0.55 + 0.45 * thick, 1.0 - 0.42 * thick, from) + (row.x - baked(u * 96.0 + uLightLay * 3.0, RIPPLES)) * 1.2 * rowsSeen, 0.0, 1.0);
      vec3 c = mix(mix(uLowShade, uHighShade, 0.6), mix(uLowLit, uHighLit, 0.55), lit) + uSunCol * shine * exp(-away * 3.0) * 0.2;
      // the haze lies under the heaps: what is far above it is seen through less of it
      float seen = exp(-tm * 0.36 / uHeap.w);
      // and what is too far off to show its cloudlets is a thin veil, not a lid
      part *= smoothstep(0.0, 0.4, sheets) * (0.5 + 0.5 * seen) * (0.55 + 0.45 * lumpsSeen);
      col = mix(col, mix(air, c, seen), part); alpha = part * 0.7; tone = lit; ripple = part;
    }
  }
  // a closed sky: one sheet with no gaps, lighter where it is thin, in rolls that get closer towards the horizon
  if (uCloud.y > 0.01) {
    vec2 q = P * 0.42 + uDrift2.xy, warp = vec2(fbm3(q * 0.7 + 1.7), fbm3(q * 0.7 + 8.3)) - 0.5;
    float f = fbm5(q + warp * 1.2), fl = fbm3(q + warp * 1.2 + uLightLay * 0.12);
    float rolls = fbm3(q * vec2(2.6, 5.0) + warp * 2.0 + 5.0);
    tone = clamp(0.5 + (f - 0.5) * (2.6 + 1.2 * uWet.w) + (f - fl) * 1.8 + (rolls - 0.5) * 0.5, 0.0, 1.0);
    vec3 sheet = mix(uLowShade * (1.0 - 0.25 * uWet.w), uLowLit, tone);
    // a closed sky is brightest low down, where one looks out under it, and has no shapes left at the horizon
    sheet = mix(sheet, mix(uSky[0], uLowLit, 0.5), max((1.0 - near) * 0.8, smoothstep(0.05, 0.015, d.y)));
    sheet += uSunCol * uSun.w * exp(-away * 2.4) * 0.35;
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
        vec3 shade = uLowShade * (0.86 + 0.2 * high + 0.12 * dusk * high);
        // what is in shade still takes the glow of the horizon, most from below
        shade += uGlow * uGlowLook.x * (0.4 + 0.6 * lobe) * (1.0 - 0.6 * high) * 0.22 * (1.0 - shade);
        // under a closed sky the heaps are the dark scud below it
        vec3 heapCol = mix(shade, uLowLit, lit * (1.0 - 0.6 * uCloud.y));
        // Once the sun is at the horizon and for a while after, its light comes up from under the clouds: their
        // undersides glow, most on the sun's side of the sky and where the cloud is thin, and their tops are
        // left in shade.
        float under = max(0.0, 1.0 - 2.0 * high), thin = 1.0 - 0.8 * smoothstep(0.02, 0.24, deep / part);
        heapCol = mix(heapCol, mix(uGlow, vec3(1.0, 0.64, 0.56), 0.34), smoothstep(-0.2, -0.08, uSun.y) * smoothstep(0.08, 0.0, uSun.y) * under * under * thin * (0.5 + 0.5 * lobe) * clamp(0.7 + 0.5 * e.x + 3.0 * sunward, 0.0, 1.3) * (1.0 - uCloud.y));
        // Where the line of sight only grazes a cloud that stands before the sun, the sun shines through. (The
        // walk ends once nothing can be seen through the cloud, at 4.2 or more: from there on this is nought.)
        heapCol += uSunCol * shine * pow(toLight, 6.0) * (max(exp(-through * 0.5) - 0.1225, 0.0) * 0.57 + (1.0 - part) * 0.3);
        // Far heaps go the colour of the air in front of them, and the furthest are lost in it. Their bases go
        // first: the haze lies under the clouds, and a line of sight to a base never leaves it.
        float seen = exp(-far / (uHeap.w * mix(0.8, 1.5, high)));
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
    float halo = exp(-max(dm - 1.0, 0.0) * mix(0.55, 0.3, veil)) * mix(0.26, 0.34, veil) + exp(-dm * 0.12) * 0.15;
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
  // rain takes the distance away: a veil that hangs in slanting shafts
  if (uWet.x + uWet.y > 0.01) {
    float shafts = fbm3(vec2(s.x * 3.4 + s.y * 1.5, s.y * 0.2) + uDrift2.zw + 3.0);
    float hung = clamp((uWet.x * 0.55 + uWet.y * 0.4) * (0.22 + 1.15 * smoothstep(0.3, 0.72, shafts)) * (1.0 - 0.6 * near), 0.0, 0.85);
    // where it falls thickest the veil is darker than the sky behind it, as a curtain of rain is
    col = mix(col, mix(uLowShade, uLowLit, 0.45 - 0.3 * smoothstep(0.45, 0.8, shafts)), hung); cover = max(cover, hung);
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
  // fog lies over everything: thickest low down, lightest where the day comes through from above, and never quite even
  if (uWet.z > 0.01) {
    float bank = fbm3(vec2(s.x * 1.1, s.y * 2.4) + uDrift2.zw + 6.0);
    vec3 mist = mix(uLowShade, uLowLit, 0.52 + 0.3 * smoothstep(-0.1, 0.75, d.y) + (bank - 0.5) * 0.34) + uSunCol * uNight.z * exp(-away * 2.2) * 0.2;
    float thickness = uWet.z * clamp(0.74 + 0.2 * bank - 0.16 * up, 0.0, 0.93);
    col = mix(col, mist, thickness); cover = max(cover, thickness);
  }
  // lightning is only ever a slow swell of light inside the cloud
  col += uFlash.z * vec3(0.62, 0.72, 1.0) * (0.25 + 0.75 * tone) * alpha * exp(-length(P - uFlash.xy) * 0.9);

  vec4 grain = cell(gl_FragCoord.xy);
  gl_FragColor = vec4(col + (grain.b + grain.a - 1.0) / 255.0, cover);
}`
