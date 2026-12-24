// The shader that paints the sky: the air and its light, stars, the moon, thin cloud far up, heap clouds or a closed
// sky, the weather, and the land along the foot of the picture. No trails and no aircraft: those are drawn over it
// on every frame (shaders.js). It is slow, and is meant to be: the scene runs it once every second or so into a
// picture that is not on the page, a strip at a time, and the display fades from each finished sky to the next,
// which is all the movement slow clouds need. Plain WebGL 1. The air and the thin cloud grew out of the sky in Tefren.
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
//   uHeap         the heaps: how many of their cells go to one unit of the layer, how strong a cell must be to grow
//                 a heap, how tall the tallest is (in heights of the cloud base), how far one can see through the
//                 air (in the same)
//   uWet          rain, snow, fog, storm, each 0 to 1
//   uDrift        how far the wind has carried the low clouds (xy) and the high ones (zw)
//   uDrift2       the same for a closed sky (xy), and for the veils of rain and fog (zw)
//   uTime         four clocks: seconds for the stars' twinkle, the slow change of the heaps' shape, seconds, and a seed
//   uNight        how many stars, how much moonlight, how much daylight, how dark
//   uFlash        lightning: where on the low layer (east, north), and how strong just now
//   uStarX, uStarY, uStarZ   the sky of the stars: a direction of the camera's, measured along these three, is a
//                 place among the stars. They turn about the pole with the hour
//   uNoise        256 by 256 random numbers (noise.js). uMoonTex: the moon's map. uShape: the shapes of the heaps (noise.js)
//
// Clocks and drifts start again from nought now and then (scene.js, CLOCKS and drifted), and nothing may jump when
// they do. So every number a noise is scaled by after a drift or a clock has been added must bring the noise round to
// where it was: a drift or clock that starts again at W needs W times the scale to be a multiple of what the noise
// repeats after (256 for uNoise; for uShape 256 where heaps stand and 64 for their bumps). That is why the low
// clouds' drift starts again at 32, why fbm doubles exactly, and why the scales here are tenths. Keep to it when
// adding a layer.
//
// What it hands back besides the colour: in alpha, how much of what is far up is hidden at this pixel (low cloud, a
// closed sky, rain, fog, the land). The trails and the aircraft are drawn that much fainter.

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

// The shapes of the heaps, each read with one look (noise.js says how they are laid out, and why the smoothing
// between pixels is done here and not by the graphics card).
// Where heaps stand, at a place counted in its pixels: it repeats after 256.
float standing(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  vec4 s = texture2D(uShape, (mod(i, 256.0) + vec2(512.5, 0.5)) / vec2(1024.0, 512.0));
  return mix(mix(s.r, s.g, f.x), mix(s.b, s.a, f.x), f.y);
}
// The bumps on a heap, at a place counted in pixels of one sheet and in sheets up: it repeats after 64 each way.
float bumps(vec3 q) {
  vec3 i = floor(q), f = q - i; i = mod(i, 64.0); f = f * f * (3.0 - 2.0 * f);
  vec4 s = floor(texture2D(uShape, (vec2(mod(i.z, 8.0), floor(i.z / 8.0)) * 64.0 + i.xy + 0.5) / vec2(1024.0, 512.0)) * 255.0 + 0.5);
  vec4 own = floor(s / 16.0), along = mix(own, s - own * 16.0, f.x);
  return mix(mix(along.r, along.g, f.y), mix(along.b, along.a, f.y), f.z) / 15.0;
}

// Heap cloud. How far inside a heap a place is: above nought inside, and deeper in is more. A field of cells says
// where heaps stand and how tall each may grow; a heap is a dome over its cell with a nearly flat base; and round
// bumps with creases between them push its surface in and out, which is what gives it its cauliflower edge. "fine"
// is how much of the bumps is wanted: far away they are smaller than a pixel and would only glitter.
// Besides, it leaves behind: the same without the bumps, as if every bump were at its fullest (hull: outside that
// there is no cloud, and the walk may take long steps), how far out a bump the place is, and how high in the heap.
// And it takes (thin) how much less cloud there is to be in this part of the picture.
float hull, crease, height, thin;
float heapAt(vec3 p, float fine) {
  float y = (p.y + dot(p.xz, p.xz) / (2.0 * EARTH) - 1.0) / uHeap.z;
  vec2 c = world(p.xz) * uHeap.x + uDrift.xy;
  // A heap grows taller the stronger its cell, but ever more slowly: its top is round, and no two are the same
  // height. The few strongest cells count as 0.9, so that it is known where no heap can be (main, below).
  float x = max((min(standing(c * 8.0), 0.9) - uHeap.y - thin) * 3.8, -1.0), a = x > 0.0 ? 0.8 * x / (x + 0.5) : x;
  // The bumps well up through a heap with time. They are smaller on a small heap and at the edge of a large one, or
  // their tops would stand free as wisps and the creases between them would cut holes through it.
  float lobes = bumps(vec3(c * 54.0, y * uHeap.z * uHeap.x * 54.0 - uTime.y * 8.0)), most = 0.36 * mix(0.5, 1.0, fine) * clamp(0.12 + 3.0 * a, 0.12, 1.0);
  // the underside hangs a little below the level of the bases, most under the middle of a heap, and is smooth
  float dome = y > 0.0 ? y * y : y * y * 500.0;
  crease = lobes; height = y; hull = a + most - dome;
  return a + mix(most * 0.5, (lobes - 0.42) * most / 0.58, 0.7 + 0.3 * smoothstep(-0.05, 0.2, y)) - dome;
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
    vec2 q = mat2(0.92, -0.39, 0.39, 0.92) * (P * 0.5) * vec2(0.34, 1.25) + uDrift.zw;
    q += (vec2(fbm3(q * 0.55 + 4.0), fbm3(q * 0.55 + 19.0)) - 0.5) * 0.9;
    float f = fbm5(q);
    wisp = smoothstep(0.66 - 0.22 * uCloud.z, 0.92, f) * (0.3 + 0.6 * uCloud.z) * near;
    vec3 c = mix(uHighShade, uHighLit, 0.55 + 0.45 * smoothstep(0.5, 0.8, f)) + uSunCol * shine * exp(-away * 3.0) * 0.25;
    col = mix(col, c, wisp * 0.8);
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

  // heap cloud in front of the moon: asked once for the middle of its face, so that the whole face is veiled alike
  // and a cloud's edge never cuts it into what looks like another phase
  thin = 0.0;
  float veil = uCloud.x > 0.05 && uMoonLook.y > 0.01 ? smoothstep(-0.3, 0.25, heapAt(uMoon.xyz * shell(max(uMoon.y, 0.02), 1.0 + 0.3 * uHeap.z), 0.0)) * smoothstep(0.05, 0.12, uCloud.x) : 0.0;

  float alpha = 0.0, tone = 0.0;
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
    alpha = uCloud.y * smoothstep(-0.01, 0.03, d.y); col = mix(col, sheet, alpha);
  }

  // Heap clouds: a walk along the line of sight through their layer, from just under the bases up, until it is
  // inside one. The place where it went in is then found closely, lit from where the light is, and the walk goes on
  // behind it for whatever lies further off. One loop does all of it, so that the shape is written into the
  // program only once.
  if (uCloud.x > 0.05 && d.y > 0.004) {
    float t0 = shell(d.y, 1.0 - 0.05 * uHeap.z), t1 = min(min(shell(d.y, 1.0 + uHeap.z), t0 + 30.0), 48.0);
    // far away, where the haze leaves little of a heap, the walk is given fewer steps
    float longest = max(0.16, (t1 - t0) / 40.0), left = mix(100.0, 44.0, smoothstep(10.0, 28.0, t0));
    float t = t0, lo = t0, hi = t0, sLo = -1.0, sHi = 1.0, looks = 0.0, stage = 0.0;
    float tHit = -1.0, sIn = 0.0, fold = 0.6, yHit = 0.7, s1 = 0.0, s2 = 0.0, s3 = 0.0, tau = 0.0;
    // what the walk only brushed on its way: how much of the picture that took, where, and whether it is still in it
    float brushed = 0.0, tBrushed = t0, skim = 0.0;
    vec3 at = d * t0, in0 = at;
    // Higher up the heaps are smaller and fewer, and overhead there are none: that part of the picture belongs to
    // the trails. And where a low sun stands they part, so that it is seen going down.
    thin = 0.5 * smoothstep(0.3, 0.8, d.y) + 0.3 * uGlowLook.z * smoothstep(0.972, 0.998, dot(flatWay, uSunFlat)) * smoothstep(0.2, 0.07, d.y);
    // the short steps taken near a heap, and how far behind its surface the walk looks to see how solid it is
    // there: a few pixels' worth each
    float fineStep = 0.022 + 0.0028 * t0, peek = 0.016 + 0.002 * t0;
    // no walk where no cell is strong enough to grow a heap, or where the haze would hide it
    if (t0 < 46.0 && 0.9 - uHeap.y - thin > -0.07) for (int i = 0; i < 116; i++) {
      float reach = stage < 2.5 || stage > 5.5 ? 0.0 : stage < 3.5 ? 0.08 : stage < 4.5 ? 0.2 : 0.46;
      at = reach > 0.0 ? in0 + uLight.xyz * reach : d * t;
      float s = heapAt(at, reach > 0.1 ? 0.0 : clamp(1.6 - t / 11.0, 0.0, 1.0));
      if (stage < 0.5) {
        if (s > 0.0 && skim < 0.5) { hi = t; sHi = s; stage = 1.0; looks = 3.0; t = 0.5 * (lo + hi); }
        else if (s > 0.0) {
          // still in what it brushed, which may yet turn out to be the heap itself: then this is where it is lit
          left -= 1.0;
          if (s * 9.0 >= 1.0 || left < 6.0) { tHit = t; sIn = s; fold = crease; yHit = height; in0 = at; stage = 3.0; }
          else { t += fineStep; if (t > t1) break; }
        } else {
          skim = 0.0;
          // Outside the hull of every heap the walk strides out, the further the emptier the air; inside one it
          // goes in steps too short to miss a bump. And never so short that it would not get through the layer in
          // the steps it has.
          lo = t; sLo = s; left -= 1.0;
          t += max(hull > 0.0 ? fineStep : clamp(-hull * 0.22, fineStep, longest), (t1 - t) / max(left, 1.0));
          if (t > t1 || left < 0.5) break;
        }
      } else if (stage < 1.5) {
        // between a step outside and a step inside, by halves
        if (s > 0.0) { hi = t; sHi = s; } else { lo = t; sLo = s; }
        looks -= 1.0;
        if (looks < 0.5) { stage = 2.0; tHit = lo + (hi - lo) * sLo / (sLo - sHi); t = tHit + peek; }
        else t = 0.5 * (lo + hi);
      } else if (stage < 2.5) {
        // A bump too thin to be solid a little way in was only brushed. It takes its share of the picture, and the
        // walk goes on in short steps for what is behind it: mostly the heap the bump belongs to.
        float solid = clamp(s * 9.0, 0.0, 1.0);
        if (solid < 1.0 && left > 6.0) {
          brushed = 1.0 - (1.0 - brushed) * (1.0 - solid); tBrushed = tHit; tHit = -1.0;
          stage = 0.0; skim = 1.0; lo = t; sLo = min(s, 0.0) - 0.001; t += fineStep; left -= 1.0;
        } else { sIn = s; fold = crease; yHit = height; in0 = at; stage = 3.0; }
      }
      else if (stage < 3.5) { s1 = s; stage = 4.0; }
      else if (stage < 4.5) { s2 = s; stage = 5.0; }
      else if (stage < 5.5) { s3 = s; stage = 6.0; t = tHit + longest; if (t > t1) break; }
      else { tau += clamp(s * 4.0, 0.0, 1.0) * longest * 12.0; t += longest; if (t > t1 || tau > 5.0) break; }
    }
    if (tHit > 0.0 || brushed > 0.0) {
      float far = tHit > 0.0 ? tHit : tBrushed;
      float part = 1.0 - (1.0 - brushed) * (tHit > 0.0 ? (1.0 - clamp(sIn * 9.0, 0.0, 1.0)) * exp(-tau) : 1.0);
      // how much of the light gets to this place: through its own bumps, and through the heap. A little always
      // finds its way through.
      float shadow = max(s1, 0.0) * 2.6 + max(s2, 0.0) * 2.6 + max(s3, 0.0) * 2.2;
      float high = clamp(yHit, 0.0, 1.0), deep = smoothstep(0.25, 0.95, sIn) * (1.0 - smoothstep(0.0, 0.3, high));
      // light that comes down on a heap does not reach its underside, not even at the rim
      float under = mix(1.0, smoothstep(-0.03, 0.12, yHit), smoothstep(-0.02, 0.06, uLight.y));
      float direct = (exp(-shadow * 1.3) * 0.8 + exp(-shadow * 0.45) * 0.2) * under;
      // which way this place looks, as far as the light is concerned: towards it, or away
      float facing = clamp(0.5 + (sIn - s1) * 2.2, 0.0, 1.0);
      // the light of the whole sky: more of it higher up, less in a crease
      float open = mix(0.3, 1.0, high) * (0.55 + 0.45 * fold);
      float lit = clamp(open * 0.3 + direct * (0.5 + 0.52 * fold) * (0.84 + 0.16 * facing), 0.0, 1.0);
      // The shade is not one colour: the underside is darkest under the middle of a thick heap and in its
      // creases, the flanks take the blue of the sky above them, and at the ends of the day what looks towards
      // the glow on the horizon is warmed by it.
      vec3 shade = uLowShade * (0.74 + 0.22 * high + 0.14 * fold - 0.2 * deep);
      shade += uGlow * uGlowLook.x * (0.4 + 0.6 * lobe) * (0.35 + 0.65 * facing) * (1.0 - 0.6 * high) * 0.22 * (1.0 - shade);
      // under a closed sky the heaps are the dark scud below it
      vec3 heapCol = mix(shade, uLowLit, lit * (1.0 - 0.6 * uCloud.y));
      // the thin edge of a cloud near the sun takes its light
      heapCol += uSunCol * shine * pow(toLight, 6.0) * direct * 0.5;
      // Far heaps go the colour of the air in front of them, and the furthest are lost in it. Their bases go
      // first: the haze lies under the clouds, and a line of sight to a base never leaves it.
      float seen = exp(-far / (uHeap.w * mix(0.55, 1.15, high)));
      part *= smoothstep(52.0, 34.0, far) * smoothstep(0.05, 0.12, uCloud.x) * (1.0 - 0.45 * uCloud.y);
      col = mix(col, mix(mix(air, col, alpha), heapCol, seen), part);
      alpha = 1.0 - (1.0 - alpha) * (1.0 - part); tone = mix(tone, lit, part);
    }
  }

  // The moon: NASA's map of the near side, lit from wherever the sun is. It is painted over the heaps, dimmed all
  // over by as much heap cloud as stands in front of its middle, with the light it throws into that cloud around it.
  if (uMoonLook.y > 0.01) {
    float facing = dot(d, uMoon.xyz); vec3 off = d - uMoon.xyz * facing;
    vec2 m = vec2(dot(off, uMoonX), dot(off, uMoonY)) / uMoonLook.x; float dm = length(m) + step(facing, 0.0) * 99.0;
    float full = (1.0 - cos(6.2832 * uMoon.w)) * 0.5, seen = uMoonLook.y * (1.0 - land) * (1.0 - 0.3 * wisp) * (1.0 - uCloud.y);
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
