// Few pixels in a frame, many over time. The land and the trails are drawn smaller than they are shown, every frame a
// little beside the last, and put here into the picture that has gathered so far: there where the camera's way has moved
// it to, and held within what the pixels round about say now. So a mast that is thinner than a pixel stands still, and
// the dear parts cost a fraction of what a whole picture of them would.
import { program, SOUND, staged, WHOLE } from './gl.js'

// `soft` for something that one can look through (light with its cover), otherwise for what is solid (light, and how much
// of the clouds lies before it). `away` is how far a thing is: from the depth of a picture, or written down in kilometres.
const GATHER = soft => `
in vec2 uv; uniform sampler2D light, away, before, beforeFar;
uniform mat4 fromClip, fromView, clipBefore; uniform vec3 moved; uniform vec2 full, few, nudge, deep; uniform float fresh, dimmer, keep, rushes;
layout(location = 0) out vec4 result; layout(location = 1) out vec4 place;
${SOUND}float bright(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
${soft ? `
vec4 press(vec4 c) { return vec4(c.rgb / (1.0 + 1.2 * bright(c.rgb) / max(c.a, 1e-4)), c.a); }
vec4 loose(vec4 c) { c.a = clamp(c.a, 0.0, 1.0); c.rgb *= min(1.0, 0.68 * c.a / max(bright(c.rgb), 1e-6)); return vec4(c.rgb / max(1.0 - 1.2 * bright(c.rgb) / max(c.a, 1e-4), 0.02), c.a); }
float farOf(ivec2 c, float slant) { vec4 f = texelFetch(away, c, 0); return f.a > 0.004 ? f.r / f.a : 4000.0; }` : `
vec4 press(vec4 c) { return vec4(c.rgb / (1.0 + bright(c.rgb)), c.a); }
vec4 loose(vec4 c) { return vec4(c.rgb / max(1.0 - bright(c.rgb), 0.004), clamp(c.a, 0.0, 1.0)); }
float farOf(ivec2 c, float slant) { float z = texelFetch(away, c, 0).r; return z >= 1.0 ? 4000.0 : min(deep.x * deep.y / (deep.y - z * (deep.y - deep.x)) * slant * 0.001, 4000.0); }`}
vec4 old4(vec2 at) {
  vec2 full = vec2(textureSize(before, 0)), p = at * full, m = floor(p - 0.5) + 0.5, f = p - m;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w = w1 + w2, a = (m - 1.0) / full, b = (m + w2 / w) / full, c = (m + 2.0) / full;
  vec4 sum = textureLod(before, vec2(b.x, a.y), 0.0) * w.x * w0.y + textureLod(before, vec2(a.x, b.y), 0.0) * w0.x * w.y + textureLod(before, b, 0.0) * w.x * w.y + textureLod(before, vec2(c.x, b.y), 0.0) * w3.x * w.y + textureLod(before, vec2(b.x, c.y), 0.0) * w.x * w3.y;
  return max(sum / (w.x * w0.y + w0.x * w.y + w.x * w.y + w3.x * w.y + w.x * w3.y), 0.0);
}
void main() {
  vec2 scale = full / few, p = uv * few - 0.5 - nudge; ivec2 here = ivec2(floor(p + 0.5)), most = ivec2(few) - 1;
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0); vec3 way = view.xyz / view.w; float slant = length(way) / -way.z; vec3 ray = normalize((fromView * vec4(way, 0.0)).xyz);
  vec4 sum = vec4(0.0), mean = vec4(0.0), square = vec4(0.0), least = vec4(1e4), top = vec4(0.0); float all = 0.0, best = 0.0, near = 4000.0, own = 0.0, around = 0.0, solidOwn = 0.0, solidAll = 0.0, open = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = clamp(here + ivec2(x, y), ivec2(0), most); vec4 s = texelFetch(light, c, 0); if (!sound(s)) continue; s = press(s); float f = farOf(c, slant);
    vec2 d = (vec2(here + ivec2(x, y)) - p) * scale; float d2 = dot(d, d), k = exp(-d2 * 1.1); vec2 t = abs(d) / scale, b = mix(0.75 - t * t, 0.5 * (1.5 - t) * (1.5 - t), step(0.5, t)) * step(t, vec2(1.5)); float r = sqrt(b.x * b.y) + 1e-4; // nothing where it leaves the nine, or they would show as squares
    sum += s * k; all += k; best = max(best, k); own += f * k; if (f < 3999.0) { solidOwn += f * k; solidAll += k; } else open++;
    mean += s * r; square += s * s * r; around += r; least = min(least, s); top = max(top, s); near = min(near, f);
  }
  if (around == 0.0) { around = 1.0; least = vec4(0.0); }
  mean /= around; vec4 spread = sqrt(max(square / around - mean * mean, 0.0)), now = all > 1e-3 ? sum / all : mean; own = all > 1e-3 ? own / all : near;
  // What rushes past the camera while its shape stands still is another thing in every frame: there each pixel learns as much as the one beside it, or the rays would show as a mesh.
  now = mix(now, mean, rushes);
  if (open > 0.0 && open < ${soft ? '9.0' : '5.0'}) own = solidAll > 1e-3 ? solidOwn / solidAll : near; // ${soft ? 'where there is vapour in any of them it is as far away as that, or its thin rim would be taken for sky' : 'a pixel without a depth amid solid ones is a crack between two pieces of land'}
  vec4 was = clipBefore * vec4(ray * near * 1000.0 + moved, 1.0); vec2 then = was.xy / was.w * 0.5 + 0.5;
  bool lost = fresh > 0.5 || was.w <= 0.0 || any(lessThan(then, vec2(0.0))) || any(greaterThan(then, vec2(1.0)));
  float hurry = lost ? 9.0 : length((then - uv) * full), calm = 1.0 - smoothstep(0.02, 0.4, hurry);
float sure = 0.0;
${soft ? '' : `  // A hull far away is lower than a pixel, and a frame may miss all of it. What has gathered at the same distance is right nevertheless.
  if (!lost && near < 300.0) { float was_ = textureLod(beforeFar, then, 0.0).b; sure = 0.9 * (1.0 - smoothstep(0.03, 0.08, abs(was_ - own) / max(own, 1e-3))) * smoothstep(0.25, 0.8, near) * (1.0 - smoothstep(10.0, 40.0, hurry)); calm = max(calm, sure); }
`}${soft ? '' : `  // One hole between leaves that this frame has hit by chance would be a spark while the camera moves. It shows the sky, and its neighbours do not.
  now = min(now, mean + spread * mix(9.0, 0.25, (1.0 - calm) * smoothstep(0.10, 0.35, spread.a)));
`}  float count = 0.0; vec4 old = mean;
  if (!lost) {
    vec4 o = old4(then), f = textureLod(beforeFar, then, 0.0); o.rgb *= dimmer; old = press(o); count = f.g * min(1.0, pow(float(textureSize(before, 0).x) / full.x, 2.0)); // a smaller picture knows less
    // What fits the neighbours of now stays. Where nothing moves they may all have missed a thin thing, so there is more room.
    vec4 room = spread * mix(1.5, 4.0, calm) + 0.012 * mean + 0.0015 * calm, low = max(mean - room, mix(least - room * 0.3, vec4(-1.0), calm)), high = min(mean + room, mix(top + room * 0.3, vec4(9.0), calm)), kept = clamp(old, min(low, now), max(high, now)); kept.rgb = mix(kept.rgb, old.rgb, sure); // but whether a cloud is before it, this frame knows best
    float off = max(max(abs(kept.r - old.r), abs(kept.g - old.g)), max(abs(kept.b - old.b), abs(kept.a - old.a)));
    count *= clamp(1.0 - off * mix(5.0, 1.0, calm), 0.2, 1.0); old = kept; own = mix(own, f.b, clamp(count / (count + best) - 0.2, 0.0, 1.0) * step(abs(f.b - own), 0.2 * own));
  }
  // The empty sky and the earth from far above are smooth: there this frame knows everything, and what was before is late.
  if (near > 300.0) count *= smoothstep(0.6, 0.1, length((then - uv) * full)) * step(0.0, -fresh);
  float share = count < 0.5 ? 1.0 : mix(best / (count + best), 0.22, rushes); vec4 seen = count < 0.5 ? mix(mean, now, smoothstep(0.05, 0.6, best)) : now;
  result = loose(mix(old, seen, share)); place = vec4(near, min(count + best, keep), own, 1.0);
}`

// Lays clouds and trails over what has gathered.
const COMPOSE = air => `${air} ${SOUND}
in vec2 uv; uniform sampler2D worldLight, worldFar, veilsAbove, veilsBelow; uniform float veilsThere; uniform mat4 fromClip, fromView, cloudsClip, landClip; uniform vec4 cloudsCame, landCame; layout(location = 0) out vec4 ink; layout(location = 1) out vec4 far;
const vec3 GREY = vec3(0.2126, 0.7152, 0.0722);
// Where something is in a picture from a moment ago. came: how far the camera has come since, less what the wind has done; and the light of now against that of then, 0 for a picture of now.
vec2 before_(mat4 clip, vec3 came, vec3 ray, float far) { vec4 c = clip * vec4(ray * far * 1e3 + came, 1.0); return c.w > 0.0 ? c.xy / c.w * 0.5 + 0.5 : uv; }
// As sharp as it was: a picture that was only mixed would be softer in every other frame.
vec4 crisp(sampler2D map, vec2 at) {
  vec2 size = vec2(textureSize(map, 0)), p = at * size, m = floor(p - 0.5) + 0.5, f = p - m; if (abs(f.x - 0.5) > 0.498 && abs(f.y - 0.5) > 0.498) return textureLod(map, at, 0.0);
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w = w1 + w2, a = (m - 1.0) / size, b = (m + w2 / w) / size, c = (m + 2.0) / size;
  vec4 mid = textureLod(map, b, 0.0), l = textureLod(map, vec2(a.x, b.y), 0.0), r = textureLod(map, vec2(c.x, b.y), 0.0), d = textureLod(map, vec2(b.x, a.y), 0.0), u = textureLod(map, vec2(b.x, c.y), 0.0);
  vec4 sum = (d * w.x * w0.y + l * w0.x * w.y + mid * w.x * w.y + r * w3.x * w.y + u * w.x * w3.y) / (w.x * w0.y + w0.x * w.y + w.x * w.y + w3.x * w.y + w.x * w3.y);
  return clamp(sum, min(mid, min(min(l, r), min(d, u))), max(mid, max(max(l, r), max(d, u))));
}
void main() {
  vec2 spot = uv, there_ = uv; vec3 ray = vec3(0.0);
  if (cloudsCame.w + landCame.w > 0.0) { vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0); ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz); }
  if (cloudsCame.w > 0.0) { // Where a cloud ends its distance does too, and by that of each pixel the rims would come apart in crumbs: so this picture is drawn out softly from one distance to the next.
    vec2 cell = 2.5 / vec2(textureSize(cloudsWhere, 0)); float near = 0.0;
    for (int k = 0; k < 9; k++) { vec2 o = vec2(k % 3 - 1, k / 3 - 1); float d = textureLod(cloudsWhere, uv + o * cell, 0.0).r; near += (d < 390.0 ? 1.0 / max(d, 0.01) : 0.00025) * (o.x == 0.0 ? 0.5 : 0.25) * (o.y == 0.0 ? 0.5 : 0.25); }
    spot = before_(cloudsClip, cloudsCame.xyz, ray, 1.0 / near);
  }
  if (landCame.w > 0.0) { // Of the nearest thing round about, if it is what stands there, or else of what is behind it: a rim would come apart if each of its pixels went a way of its own.
    vec4 f = textureLod(worldFar, uv, 0.0); vec2 a = before_(landClip, landCame.xyz, ray, f.r), b = before_(landClip, landCame.xyz, ray, f.b); float far_ = textureLod(worldFar, a, 0.0).b;
    there_ = abs(far_ - f.r) < 0.12 * f.r ? a : b;
  }
  vec4 back = landCame.w > 0.0 ? crisp(worldLight, there_) * vec4(vec3(landCame.w), 1.0) : textureLod(worldLight, uv, 0.0), place = textureLod(worldFar, there_, 0.0);
  // At the rim of a hill a pixel is part hill and part the sky that the clouds hide. What that sky looks like, its neighbours know.
  vec4 cloud = textureLod(cloudsLight, spot, 0.0); if (cloudsCame.w > 0.0) cloud.rgb *= cloudsCame.w; vec4 hidden = back, ground = back; bool rim = false;
  if (back.a > 0.01 && back.a < 0.98) { ivec2 top = textureSize(worldLight, 0) - 1, i = ivec2(there_ * vec2(top + 1)); float dim = landCame.w > 0.0 ? landCame.w : 1.0; for (int k = 0; k < 8; k++) { int far_ = k < 4 ? 1 : 3; ivec2 off = (k & 1) == 0 ? ivec2(0, far_) : ivec2(far_, 0); if ((k & 2) != 0) off = -off; vec4 n = texelFetch(worldLight, clamp(i + off, ivec2(0), top), 0); n.rgb *= dim; if (n.a > hidden.a + 0.03) { hidden = n; rim = true; } if (n.a < ground.a - (k < 4 ? 0.0 : 0.3)) ground = n; } }
  if (!rim && back.a > 0.9) back.a = 1.0; // a crumb of land on the horizon would otherwise let as much of a bright sky through a dark cover
  if (veilsThere > 0.5) { vec4 veil = textureLod(veilsAbove, uv, 0.0) * smoothstep(1500.0, 3900.0, place.b); back.rgb = back.rgb * (1.0 - veil.a) + veil.rgb; hidden.rgb = hidden.rgb * (1.0 - veil.a) + veil.rgb; }
  vec3 c = back.rgb * (1.0 - cloud.a * back.a) + cloud.rgb * back.a;
  if (rim) { // the two were averaged with their light pressed together, so that is how they are told apart
    vec3 b = back.rgb / (1.0 + dot(back.rgb, GREY)), s = hidden.rgb / (1.0 + dot(hidden.rgb, GREY)), hill = max(b - s * back.a, 0.0) / (1.0 - back.a); hill = ground.a < 0.03 ? ground.rgb : min(hill / max(1.0 - dot(hill, GREY), 0.05), back.rgb * 1.2); // best of all, a neighbour is nothing but land
    c = back.rgb * (1.0 - cloud.a) + (hill * (1.0 - back.a)) * cloud.a + cloud.rgb * back.a; // where no cloud is, nothing changes
  }
  if (veilsThere > 0.5) { vec4 veil = textureLod(veilsBelow, uv, 0.0); c = c * (1.0 - veil.a) + veil.rgb; }
  if (trailsThere > 0.0) { vec4 trail = textureLod(trailsLight, uv, 0.0) * trailsThere; if (trail.a > 0.0) { vec4 there = textureLod(trailsFar, uv, 0.0); float t = there.b / max(there.a, 1e-4); c = mix(c, c * (1.0 - trail.a) + trail.rgb, smoothstep(1.02, 0.98, t / max(place.b, 1e-3))); } }
  ink = vec4(sound(vec4(c, 1.0)) ? c : vec3(0.0), 1.0); far = vec4(place.b, 0.0, 0.0, 1.0);
}`

/** What is thin are the trails, so that program is of the stage 'flights'. */
export const makeGather = (gl, air) => ({ solid: program(gl, WHOLE, GATHER(false), 'gather what is solid'), soft: staged(gl, 'flights', () => program(gl, WHOLE, GATHER(true), 'gather what is thin')), compose: program(gl, WHOLE, COMPOSE(air), 'lay everything over each other') })
