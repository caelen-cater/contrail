// The clouds: one ray for every few pixels goes through the volumes (volumes.js), and what it finds is put into a picture
// that gathers over some frames. They are drawn as if nothing else existed; whatever stands in them asks `cloudsTo` how
// much of them lies before it. So nothing solid ever has a halo.
import { EARTH } from '../math.js'
import { FAR, FAR_CLOUDS } from '../far.js'
import { flat, into, program, SOUND, staged, texture, whole, WHOLE } from '../gl.js'
import { ICE } from '../weather/ice.js'

// What a cloud is, for every shader that asks. The sky has up to MOST layers of cloud, each with a wind of its own. `airOf(n, at)`
// is a place in the air of layer n, in which its clouds stand still: metres to the east and south in x and z, and the
// height above the round earth in y.
export const MOST = 4
const FORM = `
uniform sampler3D cloudLamp;
uniform int cloudLayers;
uniform vec4 cloudBox[${MOST}];  // how wide the sky is until it repeats, the bottom and the top of the layer, the base of the clouds
uniform vec4 cloudPart[${MOST}]; // where its floors are in the shell and in the lamp: the first and how many, in shares of the volume
uniform vec4 cloudForm[${MOST}]; // the size of its heads against a fair cumulus, how far they stand out, how soft it is, how torn
uniform vec4 cloudLook[${MOST}]; // how much light it takes in a metre, how well light seeps through, whether it has a level base, how much the large waves take
uniform vec4 cloudWind[${MOST}]; // where its air has got to, once for the piece that repeats, once for the large waves
uniform vec4 cloudFade[${MOST}]; // how many metres it has shrunk, half a floor, the height at which its water has turned into ice, how much less there is of it where the weather is better
uniform vec4 cloudOver;          // the cover over the land: how closed it is, how much light seeps through it, and how much sunlight the thin sheets leave
uniform vec2 cloudDrift;         // how far the air has come, for the clouds that are only a pattern
uniform vec3 keyTo, keyLight;     // the direction and the light of the sun or the moon, whichever throws the shadows
uniform vec3 keyFlat;            // the same direction as it stands over the eye
const float REACH = 130.0;       // the billows move the surface by no more than this, for clouds of size 1
vec3 airOf(int n, vec3 at, float high) { return vec3(at.x + cloudWind[n].x, high, at.z + cloudWind[n].y); }
float riseIn(int n, float y) { return clamp((y - cloudBox[n].y) / (cloudBox[n].z - cloudBox[n].y), cloudFade[n].y, 1.0 - cloudFade[n].y); }
vec4 lampAt(int n, vec3 q) { return textureLod(cloudLamp, vec3(q.xz / cloudBox[n].x, cloudPart[n].z + cloudPart[n].w * riseIn(n, q.y)), 0.0); }
`
// How deep a place lies inside a cloud, in metres, and over how many metres its rim becomes thick. 'wide' is what one
// pixel covers there: finer cells are not drawn. Large clouds are crisp above and soft below, small ones are torn.
const DEPTH = `
uniform sampler3D shell, billows;
vec2 shellAt(int n, vec3 q) { return textureLod(shell, vec3(q.xz / cloudBox[n].x, cloudPart[n].x + cloudPart[n].y * riseIn(n, q.y)), 0.0).rg; }
// Clouds dissolve by shrinking. Waves far wider than the piece that repeats make some regions poorer, so that nobody sees it repeat.
// spare: how much poorer the large weather is far away from home, 0 to 1.
float lessAt(int n, vec3 q, float spare) {
  float wave = cloudLook[n].w > 0.0 ? clamp(2.6 * (0.80 - dot(textureLod(billows, vec3((q.xz - cloudWind[n].xy + cloudWind[n].zw) / 61000.0, 0.37).xzy, 0.0), vec4(0.40, 0.25, 0.20, 0.15))), 0.0, 1.0) : 0.0;
  // Not everywhere at once: here they are gone while they still stand there.
  float early = cloudFade[n].x > 0.0 ? clamp(2.6 * (0.82 - dot(textureLod(billows, vec3(q.xz * 2.0 / cloudBox[n].x, 0.61).xzy, 0.0), vec4(0.40, 0.25, 0.20, 0.15))), 0.0, 1.0) : 0.0;
  // One storm at a time: the next ones, which are the same again, stay out of sight.
  float again_ = cloudFade[n].w < -0.5 ? 3000.0 * smoothstep(54e3, 70e3, distance(q.xz - cloudWind[n].xy, eye.xz)) : 0.0;
  return cloudFade[n].x * (1.0 + 2.2 * early) + cloudLook[n].w * wave + 520.0 * cloudForm[n].x * max(cloudFade[n].w, 0.0) * spare + again_;
}
float frail, pockets; // how much of its water a cloud has at the last place that was asked about, and whether that is a thick or a thin part of its inside, from -1 to 1
float depthAt(int n, vec3 q, vec2 e, float wide, bool near, out float soft, out float crease) {
  float size = cloudForm[n].x, level = cloudLook[n].z, high = q.y; q /= size; wide /= size;
  e.y = mix(e.y, 1.0, 0.85 * smoothstep(30.0, 240.0, cloudFade[n].x / size)); // what goes when the weather changes goes in shreds, and comes so
  float weak = max(e.y, 0.0), boils = max(-e.y, 0.0), y = q.y - cloudBox[n].w / size, side = smoothstep(5.0, 100.0, y * 1.1 + 25.0 - e.x / size), calm = mix(1.0, mix(mix(0.3, 1.0, side), 1.0, smoothstep(0.0, mix(260.0, 110.0, weak), y)), level); // the foot is level, but its edge is ragged
  vec4 b = textureLod(billows, q * vec3(20.0 / 32000.0, 17.0 / 32000.0, 20.0 / 32000.0), log2(max(wide, 1.0) / 12.5)) - 0.74;
  float torn = clamp(weak + cloudForm[n].w + b.r * 1.2 + 0.12 + (0.38 * side * smoothstep(420.0, 60.0, y) - 0.35 * smoothstep(0.0, 700.0, y)) * level - 0.4 * boils, 0.0, 1.0), push = calm * cloudForm[n].y;
  // Ice: no heads, but threads that the wind has drawn out.
  float ice = smoothstep(-900.0, 700.0, high - cloudFade[n].z);
  if (ice > 0.0) {
    vec4 thread = textureLod(billows, vec3(q.x * 0.0000875 + q.z * 0.0000375, q.y * 0.0003, q.z * 0.000625 - q.x * 0.00025), log2(max(wide, 1.0) / 20.0)) - 0.74;
    b = mix(b, thread * mix(vec4(0.16, 0.22, 0.3, 0.4), vec4(0.62, 0.7, 0.8, 0.9), weak) - 0.14 * weak * weak, ice); torn = mix(torn, weak, ice); // smooth as a sheet where it is thick, and in threads where it ends
  }
  // Heads within heads only where a cloud still grows, and there on its crowns. What has come to rest is round and smooth.
  float knobs = clamp(0.22 + 0.9 * boils - 0.5 * weak + 0.45 * smoothstep(-0.42, 0.12, b.r), 0.0, 1.0) * (1.0 - ice) + ice;
  float small = knobs * smoothstep(-0.55, 0.08, b.g); // the smaller sit on the crowns of the larger
  crease = calm * (b.g * mix(0.45, 1.0, knobs) + 0.7 * b.b * small) - 0.1 * (1.0 - calm);
  float d = e.x / size + push * dot(b, vec4(196.0, mix(66.0, 126.0, knobs), mix(14.0, 88.0, small), mix(4.0, 46.0, small))) - torn * 28.0;
  // The finer cells add no more than 20 metres, so outside they need not be asked.
  if (near && wide < 12.0 && d > -20.0) {
    vec3 swirl = (b.gba) * mix(14.0, 60.0, torn);
    vec4 s = textureLod(billows, (q.zyx + vec3(31.0, 7.0, 13.0) + swirl) * (164.0 / 32000.0), log2(max(wide, 0.05) / 1.52)) - 0.74;
    float show = mix(0.2, 1.0, calm) * smoothstep(12.0, 6.0, wide) * max(mix(mix(0.3, 0.85, smoothstep(5.0, 0.6, wide)), 1.0, knobs), torn); // even a smooth side has folds when one is near
    crease += show * (0.7 * s.r + 0.65 * s.g + 0.55 * s.b + 0.4 * s.a);
    d += show * (dot(s, vec4(24.0, 15.5, 10.5, 7.0)) - torn * 34.0 * (s.g + s.b));
    if (wide < 1.6) {
      vec4 f = textureLod(billows, (q.yxz + s.gba * 9.0 + swirl * 0.4) * (1804.0 / 32000.0), log2(max(wide, 0.02) / 0.139)) - 0.74;
      d += show * smoothstep(1.6, 0.6, wide) * dot(f, vec4(6.5, 4.6, 2.9, 1.7)) * mix(1.0, -1.6, torn);
      crease += show * smoothstep(1.6, 0.6, wide) * (0.5 * f.r + 0.5 * f.g + 0.4 * f.b);
    }
  }
  float large = max(size, 1.0); // a storm has larger heads than a fair cloud, but no larger droplets
  soft = max(mix(mix(60.0 / large, mix(30.0, 7.5, knobs), smoothstep(0.0, 380.0 / large, y) * level + 0.6 * (1.0 - level)), 75.0 / large, torn * torn) * cloudForm[n].z * (1.0 + 0.9 * weak * weak) + (230.0 + 420.0 * weak) * ice, wide * 2.0) * size;
  frail = (1.0 - 0.6 * weak) * (1.0 - (0.6 + 0.3 * weak) * ice) * mix(1.0, mix(0.2, 1.0, smoothstep(0.0, 420.0 / large, y)), level); pockets = clamp((b.r + 0.30) * 2.2 + (b.g + 0.28) * 1.1, -1.0, 1.0); // the higher over its foot, the more water a cloud carries
  return d * size;
}
`
const SHADE = `
// How much of the sun, or of the moon, reaches a place past the clouds of one layer.
float shadeIn(int n, vec3 at, float high) {
  if (high > cloudBox[n].z || (high < cloudBox[n].y && keyFlat.y <= 0.0)) return 1.0;
  vec3 q = airOf(n, at, high); if (high < cloudBox[n].y) q += keyFlat * ((cloudBox[n].y - high) / max(0.03, keyFlat.y));
  return mix(lampAt(n, q).a, 1.0, smoothstep(100.0, 400.0, cloudFade[n].x / cloudForm[n].x));
}
// The same for the layers above one of them.
float shadeOver(int but, vec3 at, float high) { float left = cloudOver.z; for (int n = 0; n < cloudLayers; n++) if (n != but && cloudBox[n].z > cloudBox[but].z) left *= shadeIn(n, at, high); return left; }
/** Light that has found its way through a closed cover has lost most of its colour. */
vec3 dulled(vec3 c) { return mix(c, dot(c, vec3(0.3, 0.5, 0.2)) * mix(vec3(0.90, 1.0, 1.13), vec3(0.965, 1.0, 1.04), smoothstep(0.05, 0.35, keyFlat.y)), 0.84); }
/** How bright everything is below a closed cover: what seeps through it. */
vec3 seepFrom(vec3 at, vec3 sky) { vec3 up = upAt(at); return dulled(cloudOver.y * (keyLight * lightAt(heightOf(at) * 1e-3, dot(up, keyTo)) * exposure * max(dot(up, keyTo), 0.0) + sky) / PI); }
vec3 seepAt(vec3 at) { return seepFrom(at, skyAt(at, upAt(at))); }
/**
 * What clouds leave of the light that the air adds on a way that lies in their shade by this much. Under a closed cover the
 * sun is not in it at all: the air throws about the grey light that is there, as much of every colour as it has taken, and
 * so what is far away becomes as grey as the cover, neither blue nor brown.
 */
vec3 shaded(vec3 air, vec3 left, float shade) {
  if (shade <= 0.0) return air;
  return mix(air, cloudOver.x > 0.0 ? mix(air * 0.45, seepAt(eye) * 1.15 * (1.0 - left), cloudOver.x) : air * 0.45, shade);
}
/** How much of the sun, or of the moon, reaches a place past all clouds. */
float shadeAt(vec3 at) {
  float high = heightOf(at), left = cloudOver.z; for (int n = 0; n < cloudLayers; n++) left *= shadeIn(n, at, high);
  if (cloudOver.x > 0.85 && high < cloudOver.w + 900.0) left *= mix(1.0, smoothstep(0.02, 0.14, keyFlat.y), smoothstep(0.85, 1.0, cloudOver.x)); // a low sun would have to come through a hundred kilometres of a closed cover
  return left;
}
`

/** For whoever looks into the clouds itself. Comes after CLOUDS. */
export const CLOUD_FORM = DEPTH

/** What anything that stands in this sky asks its clouds. Comes after the text of the air. */
export const CLOUDS = `${FORM} ${SHADE}
uniform sampler2D cloudsLight, cloudsWhere; uniform mat4 toClip; // from the eye into the picture
/** The clouds before a place: their light, with the air in front of them, and how much they hide. */
vec4 cloudsTo(vec3 at) {
  vec4 clip = toClip * vec4(at - eye, 1.0); vec2 spot = clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5;
  vec4 cloud = textureLod(cloudsLight, spot, 0.0); if (cloud.a < 1e-4) return vec4(0.0);
  float far = textureLod(cloudsWhere, spot, 0.0).a, here = distance(at, eye) * 1e-3;
  return cloud * smoothstep(0.94, 1.06, here / max(far, 1e-3));
}
float cloudsLeave(vec3 at) { return 1.0 - cloudsTo(at).a; }
/** The air on the way to a place, where the clouds let the sun into it. */
vec3 airUnder(vec3 at, out vec3 left) {
  vec4 clip = toClip * vec4(at - eye, 1.0); vec3 air = airTo(at, left);
  return shaded(air, left, textureLod(cloudsWhere, clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5, 0.0).g);
}
/** The light of something at a place, as it comes to the eye through the air, and how much of the clouds in this direction lies before it. */
vec4 under(vec3 light, vec3 at) {
  vec4 clip = toClip * vec4(at - eye, 1.0); vec2 spot = clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5; vec4 place = textureLod(cloudsWhere, spot, 0.0); vec3 left, air = airTo(at, left);
  return vec4(light * left + shaded(air, left, place.g), smoothstep(0.94, 1.06, distance(at, eye) * 1e-3 / max(place.a, 1e-3)));
}
uniform sampler2D trailsLight, trailsFar; uniform float trailsThere;
/** The same for something that is drawn when clouds and trails lie in the picture already. */
vec3 seen(vec3 light, vec3 at) {
  vec4 c = under(light, at), clip = toClip * vec4(at - eye, 1.0); vec2 spot = clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5; vec4 cloud = textureLod(cloudsLight, spot, 0.0) * c.a; c.rgb = c.rgb * (1.0 - cloud.a) + cloud.rgb;
  if (trailsThere > 0.5) { vec4 trail = textureLod(trailsLight, spot, 0.0) * smoothstep(0.98, 1.02, distance(at, eye) * 1e-3 / max(textureLod(trailsFar, spot, 0.0).b / max(textureLod(trailsFar, spot, 0.0).a, 1e-4), 1e-3)); c.rgb = c.rgb * (1.0 - trail.a) + trail.rgb; }
  return c.rgb;
}
`

// What light there is for the clouds changes slowly over the land. So it is worked out for a frame in a small table, a square
// of places round the eye for each kind of light and each layer, finest near by. The march only looks it up, which spares it
// a third of its text (a second or two before anything is seen on a computer with Windows) and much work besides.
// Kinds: 0 and 1 the sun or the moon at the foot and at the top of a layer; 2 and 3 the sky there; 4 from below; 5 from
// straight above; 6 what is left of a sunset in the west; 7 what seeps through a closed cover at the eye.
const PLACES = 24, KINDS = 8, ROOM = 260000
const TONES = `
uniform sampler2D cloudTones;
vec3 toneAt(int n, int kind, vec2 off) { vec2 s = clamp(off / ${ROOM}.0, -1.0, 1.0); s = sign(s) * sqrt(abs(s)); return textureLod(cloudTones, (vec2(kind, n) * ${PLACES}.0 + (s * 0.5 + 0.5) * ${PLACES - 1}.0 + 0.5) / vec2(${KINDS * PLACES}, ${MOST * PLACES}), 0.0).rgb; }
`
const TONES_MAKE = air => `${air} ${FORM} ${SHADE}
in vec2 uv; layout(location = 0) out vec4 tone;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), cell = p % ${PLACES}; int kind = p.x / ${PLACES}, n = p.y / ${PLACES}; tone = vec4(0.0, 0.0, 0.0, 1.0); if (n >= max(cloudLayers, 1)) return;
  vec2 s = vec2(cell) / ${PLACES - 1}.0 * 2.0 - 1.0, off = sign(s) * s * s * ${ROOM}.0, over = eye.xz + off; float r2 = dot(over, over), R = 1.0e3 * RG;
  vec3 level = vec3(over.x, -r2 / (R + sqrt(R * R - r2)), over.y), up = kind == 7 ? upAt(eye) : upAt(level), at = kind == 7 ? eye : level + up * (kind == 1 || kind == 3 ? cloudBox[n].z : cloudBox[n].y);
  float high = dot(up, sunTo), gone = smoothstep(0.14, -0.03, high) * (1.0 - cloudOver.x);
  if (kind == 6 && gone <= 0.0) return;
  vec3 key = keyLight * lightAt(heightOf(at) * 1e-3, dot(up, keyTo)) * exposure, first = kind == 4 ? -up : kind == 6 ? normalize(sunTo - up * high + up * 0.12) : up, sky = vec3(0.0);
  int looks = kind == 2 || kind == 3 ? 2 : 1; for (int k = 0; k < looks; k++) sky += skyAt(at, k == 0 ? first : normalize(cross(up, vec3(0.31, 0.0, 0.95)))) * (looks == 1 ? 1.0 : k == 0 ? 0.65 : 0.35);
  tone.rgb = kind < 2 ? key : kind == 4 ? sky * mix(1.0, cloudOver.y, cloudOver.x) : kind == 6 ? sky * gone : kind == 7 ? seepFrom(eye, sky) : sky;
}`

const MARCH = air => `${air}
${FORM} ${DEPTH} ${TONES} ${SHADE.replaceAll('seepAt(eye)', 'toneAt(0, 7, vec2(0.0))')} ${FAR} ${FAR_CLOUDS}
uniform vec3 effort; // places looked at along a ray, towards the sun, and in the air
uniform sampler2D grain, cloudsWhere; uniform float fresh, lens; uniform mat4 clipBefore; uniform mat4 fromClip, fromView; uniform vec2 full, nudge; uniform float often, turn, haste;
uniform vec4 towns[6]; uniform float townLight;
layout(location = 0) out vec4 light; layout(location = 1) out vec4 where;

float lobe(float g, float c) { float g2 = g * g; return (1.0 - g2) / (12.566371 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
float phase(float c, float k) { return mix(lobe(0.82 * k, c), lobe(-0.28 * k, c), 0.32); }

// Where the ray is in a layer of the clouds, in metres.
void slab(float mu, vec4 box, out float from, out float to) {
  float h = eyeUp.w * 1e-3, low = box.y * 1e-3, high = box.z * 1e-3; bool ground = mu < edgeOf(h);
  from = 0.0; to = -1.0;
  if (h < low) { if (ground) return; from = meets(h, mu, low, true); to = meets(h, mu, high, true); }
  else if (h < high) { float down = mu < 0.0 ? meets(h, mu, low, false) : -1.0; to = down > 0.0 ? down : meets(h, mu, high, true); }
  else { from = meets(h, mu, high, false); if (from < 0.0) { from = 0.0; return; } float down = meets(h, mu, low, false); to = down > 0.0 ? down : meets(h, mu, high, true); }
  from *= 1000.0; to *= 1000.0;
}
// Towns shine at the clouds above them: each is a round field of lamps. (x, z, radius, how bright)
vec3 townsAt(vec3 at, float y) {
  float sum = 0.0; for (int i = 0; i < 6; i++) { vec2 d = at.xz - towns[i].xy; float r = towns[i].z, l = dot(d, d) + y * y; sum += towns[i].w * r * r * y * y / (l * (l + r * r)); }
  return vec3(1.0, 0.60, 0.29) * sum * townLight;
}

// Thin vapour that hangs about the clouds of a layer, in shreds and swathes: where they have dissolved, over the gaps between them, along
// their foot. It is as flat as the air is still, so a ray looks for it only where it goes through one of a few heights.
float hangsAt(int k) { return k < 2 ? (k < 1 ? -330.0 : -140.0) : k < 3 ? 30.0 : k < 4 ? 300.0 : 690.0; } // no table: cards keep one that a loop looks into in slow memory
float mistAt(int n, vec3 q, int which, float wide, float t) {
  float k = float(which); vec2 p = q.xz / 16000.0 + vec2(0.37, 0.19) * k; // all of these fit into the piece of sky that repeats
  float deep = shellAt(n, q).r / cloudForm[n].x, beside = smoothstep(-430.0, -40.0, deep); if (deep > 20.0) return 0.0;
  vec4 a = textureLod(billows, vec3(p.x * 3.0, 0.13 + 0.31 * k, p.y * 4.0), max(0.0, log2(wide * 4.0 / 125.0)));
  float there = smoothstep(0.60, 0.86, dot(a, vec4(0.5, 0.25, 0.15, 0.1)) + 0.10 * beside); if (there <= 0.0) return 0.0;
  vec2 bend = (a.gb - 0.74) * vec2(0.10, 0.11);
  vec4 b = textureLod(billows, vec3(p.x * 7.0, 0.57 + 0.31 * k, p.y * 15.0) + vec3(bend.x, 0.0, bend.y * 2.0), max(0.0, log2(wide * 15.0 / 125.0)));
  float torn = dot(b, vec4(0.35, 0.3, 0.2, 0.15));
  if (wide < 6.0 && torn > 0.35) { vec4 c = textureLod(billows, vec3(p.x * 36.0, 0.23 + 0.31 * k, p.y * 64.0) + (b.gbr - 0.74) * 0.35, max(0.0, log2(wide * 64.0 / 125.0))) - 0.74; torn += smoothstep(6.0, 1.5, wide) * dot(c, vec4(0.16, 0.13, 0.10, 0.07)); }
  return ((which == 2 ? 0.10 : 0.035) + 0.40 * beside) * smoothstep(20.0, -60.0, deep) * there * smoothstep(0.54, 0.88, torn + 0.10 * beside) * smoothstep(60.0, 420.0, t) * (1.0 - smoothstep(30e3, 70e3, t));
}

void main() {
  vec2 spot = (floor(gl_FragCoord.xy) * often + nudge) / full;
  vec4 view = fromClip * vec4(spot * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  float pixel = 2.0 * fromClip[1][1] / full.y, mu = dot(ray, eyeUp.xyz), edge = edgeOf(eyeUp.w * 1e-3);
  // Clouds go on a little way below the horizon. The land hides that, and its rim finds them where it asks between two rays.
  bool lifted = false;
  if (mu < edge && mu > edge - 4.0 * often * pixel && eyeUp.w > 0.0 && eyeUp.w < cloudBox[0].y) { lifted = true; ray = normalize(ray + eyeUp.xyz * (edge - mu + 2e-5)); mu = max(dot(ray, eyeUp.xyz), edge + 1e-5); }
  float cosine = dot(ray, keyTo), sunward = 0.5 + 0.5 * cosine; sunward *= sunward * sunward;
  float luck = fract(texelFetch(grain, ivec2(gl_FragCoord.xy) & 63, 0).r + turn * 0.6180339887);
  float luck2 = fract(texelFetch(grain, (ivec2(gl_FragCoord.xy) + ivec2(29, 13)) & 63, 0).r + turn * 0.7548776662);

  float froms[${MOST}], tos[${MOST}], start = 1e9, last = -1.0;
  if (eyeUp.w < 9e4) for (int n = 0; n < cloudLayers; n++) { slab(mu, cloudBox[n], froms[n], tos[n]); if (tos[n] <= froms[n]) { froms[n] = 1e9; tos[n] = -1.0; } else { tos[n] = min(tos[n], 260000.0); start = min(start, froms[n]); last = max(last, tos[n]); } }
  light = vec4(0.0); where = vec4(400.0, 0.0, 0.0, 0.0);
  float through_ = 1.0, far = 0.0, sum = 0.0; vec3 glow = vec3(0.0);
  // Thin vapour hangs about clouds that stand on a level foot, and below that foot for one who comes out of it.
  int hung = 0, hanging = 0, m = 0; for (int n = 0; n < cloudLayers; n++) if (cloudFade[n].w > 0.5 && (hanging == 0 || cloudFade[n].x < cloudFade[m].x)) { m = n; hanging = 5; } // of two weathers that change places, about the one that is more there
  float foot = cloudBox[m].w, below = smoothstep(-520.0, -120.0, eyeUp.w - foot); if (below <= 0.0) hanging = 0; // from the ground nobody sees it
  if (last > start || (hanging > 0 && mu < 0.0 && below > 0.0 && eyeUp.w < foot)) {
    int within = -1, deeper = 0; float ahead = lens, airy = mix(0.65, 0.2, smoothstep(90.0, 300.0, lens)), over = 1.0, spare = 1.0 - coverAt(eye.xz), asked = 0.0; spare *= spare;
    for (int n = 0; n < cloudLayers; n++) if (eyeUp.w > cloudBox[n].y && eyeUp.w < cloudBox[n].z) {
      vec3 q = airOf(n, eye, eyeUp.w); vec2 e = shellAt(n, q); e.x -= lessAt(n, q, spare); float s, c, d = depthAt(n, q, e, 0.1, true, s, c);
      if (d > 0.0) { within = n; over = shadeOver(n, eye, eyeUp.w); } ahead = max(ahead, lens + clamp((d + 20.0) * 2.0, 0.0, 280.0)); airy = min(airy, mix(0.65, 0.2, smoothstep(-40.0, 15.0, d))); // who is in the middle of it sees farther into it too
    }
    float tones[8]; float spread = 1.0, wane = mix(0.52, 0.44, smoothstep(0.75, 0.98, cosine));
    for (int n = 0; n < 8; n++) { tones[n] = phase(cosine, spread); spread *= mix(0.52, 0.70, smoothstep(0.1, 0.9, cosine)); } // thrown on a few times, light still goes mostly forwards: that is the bright rim against the sun
    // The light at the bottom and at the top of the layer, there where the ray is.
    vec3 dim = cloudOver.x > 0.0 ? toneAt(0, 7, vec2(0.0)) * PI * 0.9 : vec3(0.0); float known = -1e9; int knownOf = -1; vec3 sunLow, sunHigh, overLow, overHigh, under, west; float thin_ = 1.0;

    float t = start + luck * (within < 0 ? max(12.0, start * 0.004) : 2.5), before = start, cloud = -1.0;
    bool upwards = mu > 0.0; float h_ = eyeUp.w * 1e-3;
    for (int i = 0; i < int(effort.x) + 5; i++) {
      // Where the ray goes through that vapour next, the nearest first.
      int which = upwards ? hung : 4 - hung; float hang_ = hangsAt(which) * cloudForm[m].x, high_ = (foot + hang_) * 1e-3, to = 1e9;
      if (hung < hanging) to = high_ > h_ ? (mu > edge || h_ < 0.0 ? meets(h_, mu, high_, true) * 1e3 : -1.0) : mu < 0.0 ? meets(h_, mu, high_, false) * 1e3 : -1.0;
      if (hung < hanging && (t > to || t > last || i >= int(effort.x))) {
        hung++; if (to <= 0.0 || to > 7e4) { i--; continue; }
        vec3 at = eye + ray * to, q = airOf(m, at, heightOf(at)); float much = (1.0 - smoothstep(0.0, 200.0, cloudFade[m].x)) * (which < 2 ? 0.8 : 1.0) * smoothstep(0.0, 140.0, abs(eyeUp.w - foot - hang_)) * below * smoothstep(0.02, 0.10, abs(dot(ray, upAt(at)))) /* seen along its height it would be a line across everything */, thick = much > 0.01 ? much * mistAt(m, q, which, to * pixel, to) : 0.0; i--; if (thick < 1e-3) { if (eyeUp.w > foot) { far += to * 1e-4 * through_; sum += 1e-4 * through_; } continue; } // its place is told even where there is none, or what gathers would tear between the two
        vec3 up = upAt(at); float a = 1.0 - exp(-thick / max(abs(dot(ray, up)), 0.12)), lit_ = lampAt(m, q).a * cloudOver.z;
        glow += through_ * a * (toneAt(m, 0, at.xz - eye.xz) * mix(0.016, 0.75 * tones[0] + 0.055, lit_) + toneAt(m, 5, at.xz - eye.xz) * mix(0.05, 0.13, lit_)); far += to * through_ * a; sum += through_ * a; through_ *= 1.0 - a; continue;
      }
      if (t > last || i >= int(effort.x)) break;
      vec3 at = eye + ray * t, q; vec2 e = vec2(-1e9, 0.0); int n = -1;
      float y = heightOf(at), wide = t * pixel, fine = max(3.0, t * 0.0039), least = fine * (1.0 + float(i) * 0.012 + float(i * i) * 0.0005), jump = 1e9;
      if (t - asked > 5000.0) { asked = t; float c = 1.0 - coverAt(at.xz); spare = c * c; } // there is less of them where the weather is better
      // Which layer the place is in, or how far away the next one is.
      for (int k = 0; k < cloudLayers; k++) {
        if (t < froms[k]) { jump = min(jump, froms[k] - t + luck * max(12.0, t * 0.004) * cloudForm[k].x); continue; }
        if (t > tos[k]) continue;
        vec3 here = airOf(k, at, y); vec2 s = shellAt(k, here); float most = REACH * cloudForm[k].x * cloudForm[k].y;
        if (s.x - cloudFade[k].x > -most) s.x -= lessAt(k, here, spare); else s.x -= cloudFade[k].x;
        if (s.x < -most) jump = min(jump, (-s.x - most) * 0.92 + 28.0 * cloudForm[k].x);
        else if (s.x > e.x) { e = s; q = here; n = k; }
      }
      if (n < 0) { before = t; t += max(max(least, jump), t * 0.006 * cloudForm[cloudLayers - 1].x * (1.0 + 0.03 * float(max(i - 36, 0)))); within = -1; continue; } // the farther and the longer it has been under way, the larger are its strides
      float soft, crease, d = depthAt(n, q, e, wide, true, soft, crease);
      if (d <= 0.0) { before = t; t += max(least, min(jump, -d * 0.45)); within = -1; continue; }
      // Back to where the cloud begins, so that every ray goes in from its very surface; or, once inside, towards the sun: a few
      // places near by in full detail, and then what the volume knows. Both ask in one place of this text, because every
      // place where depthAt stands costs a computer with Windows half a second before anything is seen.
      bool enters = within != n; float from_ = max(before, froms[n]), to_ = t, water = frail, pocket = pockets;
      deeper = enters ? 0 : deeper + 1; // at the surface light is looked for at every step, farther in at every second
      if (enters || cloud < 0.0 || (through_ > 0.17 && (deeper < 4 || (deeper & 1) == 0))) {
        float way = 0.0, reach_ = max(1.0, wide * 0.12) * cloudForm[n].x, out_ = 1.0; if (!enters) cloud = 0.0; int looks = enters ? 6 : int(effort.y);
        for (int k = 0; k < looks; k++) {
          if (enters && k > 2 && to_ - from_ <= fine * 0.3) break;
          float next = way + reach_ * (effort.y > 4.5 ? 11.0 : 18.0) * exp2(float(k) * 1.1), middle = enters ? 0.5 * (from_ + to_) : 0.5 * (way + next);
          vec3 spot_ = eye + ray * middle; spot_ = enters ? airOf(n, spot_, heightOf(spot_)) : q + keyFlat * middle; vec2 se = shellAt(n, spot_);
          se.x -= enters ? lessAt(n, spot_, spare) : cloudFade[n].x + 520.0 * cloudForm[n].x * max(cloudFade[n].w, 0.0) * spare;
          bool asks = enters || se.x > -REACH * cloudForm[n].x; float ss = 1.0, sc, sd = -1.0; if (asks) sd = depthAt(n, spot_, se, enters ? wide : max(wide, 1.6 + middle * 0.1), enters || k < 2, ss, sc);
          if (enters) { if (sd > 0.0) to_ = middle; else from_ = middle; continue; }
          if (asks) { float blur = 0.4 * (next - way); cloud += cloudLook[n].x * frail * smoothstep(-0.15 * blur, ss + blur, sd) * (next - way); }
          way = next; out_ = se.x;
        }
        // The volume is coarse: beside a rim it still knows of cloud where there is none any more.
        if (!enters) cloud += lampAt(n, q + keyFlat * way).r * mix(0.12, 1.0, smoothstep(-170.0, 40.0, out_ / cloudForm[n].x));
      }
      if (enters) { within = n; cloud = -1.0; at = eye + ray * to_; over = shadeOver(n, at, heightOf(at)); t = to_ + luck * max(fine, soft * 0.35) * mix(1.0, 0.35, smoothstep(6e3, 3e4, to_)); continue; }
      if (n != knownOf || abs(t - known) > max(1500.0, known * 0.15)) {
        known = t; knownOf = n; vec2 off = at.xz - eye.xz; sunLow = toneAt(n, 0, off); sunHigh = toneAt(n, 1, off); overLow = toneAt(n, 2, off); overHigh = toneAt(n, 3, off); under = toneAt(n, 4, off); west = toneAt(n, 6, off);
        if (townLight > 0.0) under += townsAt(at + upAt(at) * (cloudBox[n].y - y), max(y, 200.0));
        // No grey sky is one grey: where a cover is thinner, more light comes through, for miles.
        if (cloudOver.x > 0.3) { float w = dot(textureLod(billows, vec3(q.x / 32000.0, 0.21 + 0.17 * float(n), q.z / 32000.0) + vec3(0.13, 0.0, 0.41), 0.0), vec4(0.48, 0.30, 0.15, 0.07)); thin_ = mix(1.0, mix(0.44, 1.66, smoothstep(0.58, 0.87, w)), smoothstep(0.3, 0.9, cloudOver.x)); }
      }
      // Inside there are thinner places too, which one sees go by.
      float deep_ = smoothstep(10.0, 70.0, d / cloudForm[n].x), dense = cloudLook[n].x * water * smoothstep(0.0, soft, d) * mix(1.0, clamp(0.75 + 0.75 * crease, 0.3, 1.3), deep_)
        * mix(mix(airy, airy * 0.65 * exp2(2.0 * pocket), deep_), 1.0, smoothstep(6.0, ahead, t)); // close to the lens vapour is thin enough to look into it, and farther ahead when one is fast
      float stride = min(max(fine * (1.0 + float(i) * 0.012), soft * 0.35) * (1.0 + 2.4 * (1.0 - through_)) * (1.9 - 0.9 * water), 2.5 + 0.1 * t); // short ones before the lens, or thin mist would be grain

      vec4 lit = lampAt(n, q); float whole = 1.0 - 0.42 * smoothstep(0.12, 0.62, lit.b) * smoothstep(0.1, 0.4, keyFlat.y); whole *= mix(1.0, mix(0.58, 1.0, smoothstep(-40.0, 480.0, (y - cloudBox[n].w) / cloudForm[n].x)), cloudLook[n].z * smoothstep(0.05, 0.3, keyFlat.y)); // seen in high light, thin cloud is dimmer than thick
      float a = 1.0, b = 1.0, first = 0.0, deep = 0.0, inside = mix(1.0, 0.7, exp(-d * 0.06)) * mix(mix(0.72, 0.42, smoothstep(1100.0, 200.0, t)), 1.06, smoothstep(-0.8, 0.2, crease));
      for (int k = 0; k < 8; k++) { float l = a * tones[k] * exp(-b * cloud); if (k < 3) first += l * (k == 0 ? 1.0 : inside * whole); else deep += l * inside * whole; a *= 0.76; b *= wane; }
      float seeps = 0.036 * cloudLook[n].y * inside * whole / (1.0 + 0.068 * cloud); // what comes from everywhere at last
      float rise = clamp((y - cloudBox[n].y) / (cloudBox[n].z - cloudBox[n].y), 0.0, 1.0), open = exp(-max(d, 0.0) * 0.012) * mix(0.5, 1.1, smoothstep(-0.75, 0.3, crease));
      // Light that has been thrown about many times deep inside has lost some of the sun's colour to the sky's. Through a
      vec3 sun = mix(sunLow, sunHigh, rise), sky = mix(overLow, overHigh, rise); sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.5, 0.2))), 0.08); // between the heads it is thrown to and fro and loses blue
      // Seen from below a closed cover: no straight light of a low sun has come through all of it, and nothing shows by its colour where the sun is.
      float grey = dot(sun, vec3(0.3, 0.5, 0.2)), closed = cloudOver.x * smoothstep(150.0, -50.0, eyeUp.w - cloudOver.w), lone = mix(1.0, smoothstep(0.0, 0.11, keyFlat.y), closed);
      // closed cover comes all the light that falls on its top, and what hangs below another layer has what seeps through that.
      vec3 warm = mix(sun, grey * vec3(0.97, 1.0, 1.05), mix(0.26, 0.85, smoothstep(0.05, 0.45, keyFlat.y))), source = over * lone * (sun * first + warm * deep) + (0.2 + 0.8 * over) * mix(mix(grey * vec3(0.94, 0.98, 1.1), warm, smoothstep(0.02, 0.3, keyFlat.y)), dulled(sunHigh * max(keyFlat.y, 0.0) + overHigh * 1.15) * 1.1, cloudOver.x) * seeps
        + mix(mix(sky, dim, cloudOver.x), sky, over) * lit.g * mix(0.25, 0.17, smoothstep(0.08, 0.4, keyFlat.y)) * open + under * lit.b * 0.16 * open + west * (0.022 + 0.05 * lit.g + 0.055 * lit.b) * (0.4 + 0.6 * open);
      source = mix(source, dot(source, vec3(0.3, 0.5, 0.2)) * vec3(0.94, 1.0, 1.07), 0.82 * closed) * mix(1.0, mix(0.5, 1.0, over) * thin_ * mix(0.80, 1.46, sunward), closed);
      source *= mix(vec3(1.0), vec3(1.56, 1.53, 1.49), smoothstep(0.12, 0.5, keyFlat.y) * (1.0 - cloudOver.x)); // by day clouds are the whitest thing there is
      source *= mix(1.0, (1.28 - 0.36 * pockets + 0.25 * crease) * (1.0 + 0.2 * cosine), deep_ * (1.0 - smoothstep(ahead, ahead * 3.0, t))); // within: slow light and dark, and brighter where the sun is
      float left = exp(-dense * stride);
      float took = through_ * (1.0 - left); glow += took * source; far += t * took; sum += took;
      through_ *= left;
      if (through_ < 0.022) break;
      t += stride;
    }
    // A ray that skims along under a closed cover would find it at last, if it had strides enough. And far away nobody sees a gap in it.
    if (through_ > 0.022 && cloudOver.x > 0.6 && eyeUp.w < cloudOver.w) {
      float rest = through_ * smoothstep(0.6, 0.9, cloudOver.x) * (t < last ? 1.0 : smoothstep(25e3, 55e3, start)); glow += rest * toneAt(0, 7, vec2(0.0)) * 1.05; through_ -= rest; far += t * rest; sum += rest;
    }
  }
  // How much of the air in front lies in the shade of clouds: the shafts of light.
  if (sum > 0.0) far /= sum;
  float end = through_ < 0.5 ? min(far, 60000.0) : 60000.0, ground = mu < edgeOf(eyeUp.w * 1e-3) ? meets(eyeUp.w * 1e-3, mu, 0.0, false) * 1e3 : 1e9; end = min(end, ground);
  float shade = 0.0, weight = 0.0;
  if (eyeUp.w < 6e4) for (int i = 0; i < int(effort.z); i++) {
    float s = (float(i) + luck2) / effort.z, t = end * s * s, w = s * exp(-t / 22000.0);
    shade += w * (1.0 - shadeAt(eye + ray * t)); weight += w;
  }
  where.g = shade / max(weight, 1e-4); float dim_ = where.g;
  // A few places say little about a long way: what the pictures before have found out about the shade counts for more.
  if (fresh < 0.5) { vec4 was = clipBefore * vec4(ray * end, 1.0); vec2 then = was.xy / was.w * 0.5 + 0.5; if (was.w > 0.0 && then == clamp(then, 0.0, 1.0)) dim_ = mix(textureLod(cloudsWhere, then, 0.0).g, dim_, mix(0.12, 1.0, haste)); /* but not in a hurry: the picture before would stand in this one with its edges */ }
  if (sum > 0.0) {
    float cover = clamp((1.0 - through_) / 0.978, 0.0, 1.0), haze = 1.0 - max(smoothstep(110e3, 230e3, far), smoothstep(45e3, 90e3, eyeUp.w)); if (eyeUp.w < cloudOver.w) haze = mix(haze, 1.0, smoothstep(0.6, 0.9, cloudOver.x)) /* a closed cover goes on to the horizon */; glow *= haze; cover *= haze;
    if (lifted) far = max(far, sqrt(max(eyeUp.w, 0.0) * (2.0e3 * RG + eyeUp.w)) * 1.2); // no land in the picture is as far away
    vec3 left, air = airTo(eye + ray * far, left);
    light = vec4(glow * left + shaded(air, left, dim_) * cover, cover); where.r = far * 0.001;
  }
  float away; vec4 pattern = farClouds(ray, mu, pixel, mix(cloudBox[0].w, cloudBox[0].z, 0.45) * 1e-3, away);
  if (pattern.a > 0.0) { if (light.a < 0.02) where.r = away * 0.001; light += pattern * (1.0 - light.a); }
}`

// The thin sheets. They are smooth, so they are drawn in half the size, and need nothing to gather: those above the eye,
// which the clouds hide, and those below it, which lie over everything.
const VEILS = air => `${air} ${FORM} ${SHADE}
in vec2 uv; uniform mat4 fromClip, fromView; uniform vec2 full; uniform sampler2D cloudsWhere;
layout(location = 0) out vec4 above; layout(location = 1) out vec4 below;
vec3 keyAt(vec3 at) { return keyLight * lightAt(heightOf(at) * 1e-3, dot(upAt(at), keyTo)) * exposure; }
${ICE}
void main() {
  vec4 view = fromClip * vec4(uv * 2.0 - 1.0, 1.0, 1.0); vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  float shade = textureLod(cloudsWhere, uv, 0.0).g, pixel = 2.0 * fromClip[1][1] / full.y, mu = dot(ray, eyeUp.xyz), cosine = dot(ray, keyTo), away; above = below = vec4(0.0);
  for (int n = 0; n < sheets; n++) { vec4 thin = sheetTo(n, ray, mu, cosine, pixel, shade, away); if (thin.a <= 0.0) continue; if (eyeUp.w > sheetHow[n].x) below = below * (1.0 - thin.a) + thin; else above += thin * (1.0 - above.a); }
}`

// Puts the few pixels of this frame into the picture that has gathered so far, there where the clouds have moved to.
const SETTLE = `
in vec2 uv; uniform sampler2D light, where, before, beforeWhere;
uniform mat4 fromClip, fromView, clipBefore; uniform vec4 cloudBox[${MOST}], cloudMoved[${MOST}], eyeUp; uniform int cloudLayers; uniform vec2 full, few, nudge; uniform vec3 still; uniform float often, fresh, dimmer, haste, drift; // drift: how fast the colour of the light changes, as it does while the sun sets on a fast way.
// still: how far the camera has come, for what stands still; dimmer: this frame's exposure over that of the last
layout(location = 0) out vec4 result; layout(location = 1) out vec4 place;
const float KEEP = 14.0;
// Bright light is pressed together before it is averaged, or a few pixels would outshine all others. The light is that of
// the cloud alone, without its cover, or the rims would turn dark.
${SOUND}vec4 flat4(vec4 c) { if (!sound(c)) return vec4(0.0); float l = 1.0 + 1.2 * dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(c.a, 1e-4); return vec4(c.rgb / l, c.a); }
vec4 full4(vec4 c) { float l = 1.0 - 1.2 * dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(c.a, 1e-4); return vec4(c.rgb / max(l, 0.02), c.a); }
// No light without cover, which the curve below can make up.
vec4 tame(vec4 c) { float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)); c.a = clamp(c.a, 0.0, 1.0); return vec4(c.rgb * min(1.0, 0.80 * c.a / max(l, 1e-6)), c.a); }
vec4 sharp(sampler2D map, vec2 at, vec2 size) {
  vec2 p = at * size, m = floor(p - 0.5) + 0.5, f = p - m;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w = w1 + w2, o = w2 / w, a = (m - 1.0) / size, b = (m + o) / size, c = (m + 2.0) / size;
  vec4 sum = textureLod(map, vec2(b.x, a.y), 0.0) * w.x * w0.y + textureLod(map, vec2(a.x, b.y), 0.0) * w0.x * w.y + textureLod(map, b, 0.0) * w.x * w.y + textureLod(map, vec2(c.x, b.y), 0.0) * w3.x * w.y + textureLod(map, vec2(b.x, c.y), 0.0) * w.x * w3.y;
  // The curve swings over beside an edge, and frame after frame that would grow into a second edge.
  ivec2 i = ivec2(m - 0.5), top = ivec2(size) - 1;
  #define NEAR(x, y) texelFetch(map, clamp(i + ivec2(x, y), ivec2(0), top), 0)
  vec4 p0 = NEAR(0, 0), p1 = NEAR(1, 0), p2 = NEAR(0, 1), p3 = NEAR(1, 1);
  return clamp(sum / (w.x * w0.y + w0.x * w.y + w.x * w.y + w3.x * w.y + w.x * w3.y), min(min(p0, p1), min(p2, p3)), max(max(p0, p1), max(p2, p3)));
}
void main() {
  // Every ray round about counts less the farther off it is, and nothing where it leaves the nine: whatever is worked out from
  // them flows from pixel to pixel, or the few rays would show as a pattern of squares as soon as something moves.
  ivec2 here = ivec2(floor((gl_FragCoord.xy - nudge) / often + 0.5)), most = ivec2(few) - 1;
  vec4 sum = vec4(0.0), rough = vec4(0.0), mean = vec4(0.0), square = vec4(0.0);
  float all = 0.0, allRough = 0.0, allMean = 0.0, best = 0.0, shade = 0.0, way = 0.0, covered = 1e-5, hit = 0.0, close = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = clamp(here + ivec2(x, y), ivec2(0), most);
    vec4 s = flat4(texelFetch(light, c, 0)), w = texelFetch(where, c, 0);
    vec2 off = (vec2(here + ivec2(x, y)) * often + nudge) - gl_FragCoord.xy, t = abs(off) / often, b = mix(0.75 - t * t, 0.5 * (1.5 - t) * (1.5 - t), step(0.5, t)) * step(t, vec2(1.5)); float d2 = dot(off, off);
    float k = exp(-d2 * (often > 2.5 ? 0.6 : often > 1.5 ? 1.4 : 5.0)), v = sqrt(b.x * b.y) + 1e-4, r = b.x * b.y + 0.2 * v;
    sum += s * k; all += k; best = max(best, k); rough += s * r; allRough += r; shade += w.g * r;
    float near = (0.02 * r + k) * s.a; way += near * w.r; covered += near;
    mean += s * v; square += s * s * v; allMean += v;
    if (w.r < 390.0) { float n = v / max(w.r, 0.01); hit += n; close += n / max(w.r, 0.01); }
  }
  mean /= allMean; vec4 spread = sqrt(max(square / allMean - mean * mean, 0.0));
  rough = mix(rough / allRough, mean, haste); shade /= allRough; // in a hurry nothing gathers that would even out the grain of the rays
  float distant = covered > 1e-4 ? way / covered : 400.0, spot = hit > 0.0 ? hit / close : 400.0; // distant: of the cloud that is seen here, for what is drawn among the clouds; spot: of what is nearest round about, by which this place is found in the picture before
  vec4 now = all > 1e-3 ? sum / all : rough;
  vec2 uvHere = gl_FragCoord.xy / full;
  vec4 view = fromClip * vec4(uvHere * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz);
  // The camera and the wind have moved on since the picture before, and every layer has a wind of its own.
  float across = spot * 1000.0, high = eyeUp.w + dot(ray, eyeUp.xyz) * across + across * across * (1.0 - dot(ray, eyeUp.xyz) * dot(ray, eyeUp.xyz)) / 12742000.0, nearest = 1e9; vec3 moved = still;
  for (int n = 0; n < cloudLayers; n++) { float off = max(max(cloudBox[n].y - high, high - cloudBox[n].z), 0.0); if (off <= nearest) { nearest = off; moved = cloudMoved[n].xyz; } }
  vec4 was = clipBefore * vec4(ray * spot * 1000.0 + moved, 1.0);
  vec2 then = was.xy / was.w * 0.5 + 0.5;
  bool lost = fresh > 0.5 || was.w <= 0.0 || any(lessThan(then, vec2(0.0))) || any(greaterThan(then, vec2(1.0)));
  float count = 0.0, wrong = drift; vec4 old = rough;
  if (!lost) {
    vec4 oldPlace = textureLod(beforeWhere, then, 0.0), then4 = sharp(before, then, vec2(textureSize(before, 0))); then4.rgb *= dimmer;
    old = flat4(then4);
    count = oldPlace.b * min(1.0, pow(float(textureSize(before, 0).x) / full.x, 2.0)); // what has gathered in a smaller picture counts for less
    // Something else was there before, if it was much nearer or farther. That only happens when the camera has come a long way.
    float before2 = length(ray * spot * 1000.0 + moved) * 0.001, apart = abs(oldPlace.r - before2) / max(min(oldPlace.r, before2), 0.03);
    float other = smoothstep(0.35, 0.8, apart) * smoothstep(0.003, 0.02, length(moved) * 0.001 / max(min(spot, oldPlace.r), 0.01));
    // With few rays the edge of a cloud may lie between them: then there is more room.
    // It is drawn back towards the middle as a whole and not colour by colour, or rims would turn blue.
    vec4 room = 0.02 * mean + 0.002 * smoothstep(0.0, 0.004, mean.a), low = mean - spread * 2.2 - room, high = mean + spread * (often > 2.5 ? 2.2 : 1.6) + room, half_ = max(0.5 * (high - low), 1e-5), from = old - 0.5 * (low + high), over = abs(from) / half_;
    vec4 kept = 0.5 * (low + high) + from / max(1.0, max(max(over.r, over.g), max(over.b, over.a)));
    // Where hardly anything moves, near or far, what has gathered is right even if this frame's rays have missed a small cloud.
    float parallax = length(moved) * 0.001 / max(min(spot, oldPlace.r), 0.01) * full.y / (2.0 * fromClip[1][1]);
    kept = mix(old, kept, smoothstep(0.1, 0.5, max(parallax, 0.3 * length((then - uvHere) * full))));
    float off = max(max(abs(kept.r - old.r), abs(kept.g - old.g)), max(abs(kept.b - old.b), abs(kept.a - old.a)));
    wrong = max(wrong, smoothstep(0.02, 0.09, off)); old = mix(tame(kept), rough, other); count *= clamp(1.0 - off * 2.0, 0.15, 1.0) * (1.0 - other);
    // What rushes by, or is so far away that it is only a pattern, is better soft and right than sharp and late.
    count *= (1.0 - 0.85 * smoothstep(6.0, 40.0, parallax)) * (1.0 - haste);
    shade = mix(shade, oldPlace.g, 0.9 * (1.0 - other) * (1.0 - haste));
    if (oldPlace.a < 390.0) distant = covered > 1e-3 ? mix(distant, oldPlace.a, (1.0 - other) * (1.0 - 0.6 * best)) : oldPlace.a; // what is left of thin vapour still lies where it was
  }
  // Until enough has gathered, what lies round about helps out.
  // While the light changes, every pixel has to learn it at the same time, or those that were hit in this frame would stand out as a mesh.
  float share = count < 0.5 ? 1.0 : best / (count + best); if (!lost) share = mix(share, 0.3, wrong * (1.0 - haste));
  vec4 seen = mix(rough, now, (often > 1.5 ? smoothstep(0.8, 4.0, count) : 1.0) * step(0.02, best) * (1.0 - wrong));
  result = full4(tame(mix(old, seen, share)));
  place = vec4(spot, shade, min(count + best, KEEP), distant);
}`

// What there is of clouds for one who looks down from the edge of space: only the pattern on the earth. A program of its own,
// because that of the clouds themselves takes seconds to make, and a flight that begins up there need not wait for it.
const AFAR = air => `${air} ${FORM} ${FAR} ${FAR_CLOUDS}
uniform mat4 fromClip, fromView; uniform vec2 full, nudge; uniform float often; layout(location = 0) out vec4 light; layout(location = 1) out vec4 where;
void main() {
  vec4 view = fromClip * vec4((floor(gl_FragCoord.xy) * often + nudge) / full * 2.0 - 1.0, 1.0, 1.0); vec3 ray = normalize((fromView * vec4(view.xyz / view.w, 0.0)).xyz); float away;
  light = farClouds(ray, dot(ray, eyeUp.xyz), 2.0 * fromClip[1][1] / full.y, mix(cloudBox[0].w, cloudBox[0].z, 0.45) * 1e-3, away); where = vec4(light.a > 0.0 ? away * 0.001 : 400.0, 0.0, 0.0, 0.0);
}`

/** `march` is of the stage 'clouds', which may come after the first pictures; until then `afar` stands in for it. */
export function makeClouds(gl, air) {
  const afar = program(gl, WHOLE, AFAR(air.source), 'clouds from afar'), settle = program(gl, WHOLE, SETTLE, 'settle'), veils = program(gl, WHOLE, VEILS(air.source), 'thin sheets')
  const tones = program(gl, WHOLE, TONES_MAKE(air.source), 'light of the clouds'), table = texture(gl, { width: KINDS * PLACES, height: MOST * PLACES, format: 'rgba16f' })
  const march = staged(gl, 'clouds', () => program(gl, WHOLE, MARCH(air.source), 'clouds'))
  return { march, afar, settle, veils, tones: table, /** What light there is for the clouds, in every frame before they are drawn. */ light(values) { flat(gl); into(gl, table); tones.use().set(values); whole(gl) } }
}
export { EARTH }
