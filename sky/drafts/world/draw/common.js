// GLSL that several parts share: the maps, the round earth, numbers from a hash, and the fields.

export const MAPS = 5

export const EARTH = `
#ifndef EARTH
#define EARTH
const float ROUND = 6371e3;
/** Where a place on the map with a height above the sea is, seen from the eye: the earth falls away with distance. */
vec3 fromEye(vec2 p, float h, vec3 eye) {
  float r = dot(p, p), s = sqrt(ROUND * ROUND - r), drop = -r / (ROUND + s);
  return vec3(p.x - eye.x + p.x / ROUND * h, drop + h * s / ROUND - eye.y, p.y - eye.z + p.y / ROUND * h);
}
#endif
`

export const DICE = `
uint dice2(ivec2 p) { uint h = uint(p.x) * 0x9e3779b1u ^ uint(p.y) * 0x85ebca77u; h = (h ^ (h >> 15)) * 0x2c1b3c6du; h = (h ^ (h >> 12)) * 0x297a2d39u; return h ^ (h >> 15); }
uint again(uint h) { h = (h ^ (h >> 16)) * 0x45d9f3bu; h = (h ^ (h >> 13)) * 0x2c1b3c6du; return h ^ (h >> 15); }
float unit(uint h) { return float(h >> 8) / 16777216.; }
`

export const MAP = `
uniform highp sampler2DArray heights; uniform sampler2DArray facts, slopes, shades; uniform vec4 mapAt[${MAPS}];
/** The finest map that holds a place, and how much of it (the rest comes from the next). */
int mapFor(vec2 p, int least, out float w) {
  for (int l = least; l < ${MAPS - 1}; l++) { vec2 q = abs((p - mapAt[l].xy) / (mapAt[l].z * (mapAt[l].w - 1.)) * 2. - 1.); w = 1. - smoothstep(.8, .97, max(q.x, q.y)); if (w > 0.) return l; }
  w = 1.; return ${MAPS - 1};
}
float heightOn(int l, vec2 p) {
  vec2 q = clamp((p - mapAt[l].xy) / mapAt[l].z, vec2(0.), vec2(mapAt[l].w - 1.001)); ivec2 i = ivec2(q); vec2 f = q - vec2(i);
  float a = texelFetch(heights, ivec3(i, l), 0).r, b = texelFetch(heights, ivec3(i + ivec2(1, 0), l), 0).r, c = texelFetch(heights, ivec3(i + ivec2(0, 1), l), 0).r, d = texelFetch(heights, ivec3(i + ivec2(1, 1), l), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float heightAt(vec2 p) { float w; int l = mapFor(p, 0, w); float h = heightOn(l, p); return w < 1. ? mix(heightOn(l + 1, p), h, w) : h; }
vec3 onMap(int l, vec2 p) { return vec3(((p - mapAt[l].xy) / mapAt[l].z + .5) / mapAt[l].w, float(l)); }
/** Metres to the water's edge (negative in it), metres to what is paved, how much people live here, light of lamps. */
vec4 factsAt(vec2 p) { float w; int l = mapFor(p, 0, w); vec4 f = textureLod(facts, onMap(l, p), 0.); return w < 1. ? mix(textureLod(facts, onMap(l + 1, p), 0.), f, w) : f; }
`

// The fields. The land is cut into strips, the strips into blocks, and each block in two, again and again, until its
// fields are small enough: that makes long lines with others that end at them, as in a country that was divided by hand.
// It is worked out where it is needed, for every point in the same way, and so it is sharp at any distance.
export const FIELDS = `
vec2 bend(vec2 p) {
  return p + 430. * sin(p.yx / 1700. + vec2(1.3, 4.1)) + 95. * sin(p.yx / 610. + vec2(2.2, .7)) + 17. * sin(p.yx / 190. + vec2(.4, 3.3)) + 3.6 * sin(p.yx / 71. + vec2(5.1, 1.9));
}
struct Field { uint id; vec4 gap, kind; vec2 low, high; };
float stripAt(int i) { return (float(i) + .5 * (unit(dice2(ivec2(i, 4001))) - .5)) * 820.; }
float blockAt(int i, int j) { return (float(j) + unit(dice2(ivec2(i, 911))) + .5 * (unit(dice2(ivec2(i * 7 + 3, j))) - .5)) * 640.; }
/** gap: metres to the left, right, lower and upper edge. kind: what stands there, 0 to 1, or below 0 for a lane. */
Field fieldAt(vec2 q) {
  int i = int(floor(q.x / 820.)); float a = stripAt(i), b = stripAt(i + 1);
  if (q.x < a) { i--; b = a; a = stripAt(i); } else if (q.x >= b) { i++; a = b; b = stripAt(i + 1); }
  int j = int(floor(q.y / 640. - unit(dice2(ivec2(i, 911))))); float c = blockAt(i, j), d = blockAt(i, j + 1);
  if (q.y < c) { j--; d = c; c = blockAt(i, j); } else if (q.y >= d) { j++; c = d; d = blockAt(i, j + 1); }
  int part = int(floor(q.y / 2300.));
  vec4 kind = vec4(unit(dice2(ivec2(i, part + 5000))), unit(dice2(ivec2(i + 1, part + 5000))), unit(dice2(ivec2(i * 13 + 5, j + 9000))), unit(dice2(ivec2(i * 13 + 5, j + 9001))));
  kind = mix((kind - vec4(.42, .42, .3, .3)) / vec4(.58, .58, .7, .7), vec4(-1.), lessThan(kind, vec4(.42, .42, .3, .3)));
  uint id = dice2(ivec2(i, j + 70000)); vec2 low = vec2(a, c), high = vec2(b, d);
  for (int n = 0; n < 6; n++) {
    vec2 s = high - low; id = again(id + 0x9e37u); float r = unit(id);
    if (s.x * s.y < 11000. + 52000. * r * r) break;
    id = again(id); float t = mix(.36, .64, unit(id)); id = again(id); float k = unit(id);
    if (s.x > s.y * mix(.75, 1.3, unit(again(id + 7u)))) { float m = low.x + s.x * t; if (q.x < m) { high.x = m; kind.y = k; id ^= 0x5bd1u; } else { low.x = m; kind.x = k; } }
    else { float m = low.y + s.y * t; if (q.y < m) { high.y = m; kind.w = k; id ^= 0x5bd1u; } else { low.y = m; kind.z = k; } }
  }
  return Field(id, vec4(q.x - low.x, high.x - q.x, q.y - low.y, high.y - q.y), kind, low, high);
}
/** One place that stands for the whole field, the same for all of it. */
vec2 middleOf(Field f) { vec2 c = (f.low + f.high) * .5, p = c; for (int i = 0; i < 3; i++) p = c - (bend(p) - p); return p; }
`

// What a field is good for, decided at one place for the whole of it: woods on steep and high ground, moor above them.
export const LANDUSE = `
uniform sampler2D grain;
struct Use { vec2 middle; float high, tilt, wood, moor; bool trees; };
Use useOf(Field f) {
  Use u; u.middle = middleOf(f); float w; int l = mapFor(u.middle, 1, w); u.high = heightOn(l, u.middle);
  u.tilt = length(textureLod(slopes, onMap(max(l, 2), u.middle), 1.).xy);
  float wild = textureLod(grain, u.middle / 5200., 0.).r;
  u.wood = .04 + 1.1 * smoothstep(.10, .22, u.tilt) + .75 * smoothstep(.56, .72, wild) + .25 * smoothstep(150., 330., u.high);
  u.moor = smoothstep(250., 420., u.high + 160. * (textureLod(grain, u.middle / 1370., 0.).g - .5) + 260. * (u.tilt - .1));
  vec4 here = textureLod(facts, onMap(l, u.middle), 0.);
  u.trees = unit(again(f.id + 3u)) < u.wood && u.moor < .6 && u.high > 3. && here.z < .15 && here.x > 25.; return u;
}
`

// The light that falls out of the large window of the house.
export const HOME = `
uniform vec4 homeAt; uniform vec3 homeLook; uniform float homeLight; // homeAt: the middle of the window and half its width
vec3 homeGlow(vec3 at, vec3 n) {
  vec3 d = at - homeAt.xyz; float ahead_ = dot(d, homeLook); if (homeLight <= 0. || ahead_ < .02 || dot(d, d) > 6400.) return vec3(0.);
  vec3 side = vec3(homeLook.z, 0., -homeLook.x); float x = clamp(dot(d, side), -homeAt.w, homeAt.w), y = clamp(d.y, -1.2, 1.2); d = homeAt.xyz + side * x * .7 + vec3(0., y * .7, 0.) - at; float l = dot(d, d) + 1.5;
  return homeLight * vec3(1., .66, .36) * .34 * homeAt.w * 5.2 * ahead_ * max(dot(n, d) + .15 * sqrt(l), 0.) / (3.14159 * l * l);
}
`
