// The shaders of the display itself: what is drawn into the visible canvas on every frame, and the small ones that
// make the blurred and the tiny copy of each painted sky. The sky's own shader is in painted.js.
// Plain WebGL 1. Pixels are counted from the bottom left, as the graphics card counts them.

/** For a pass over the whole picture: one triangle that covers it. */
export const WHOLE = 'attribute vec2 a; varying vec2 vAt; void main() { vAt = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }'

const HEAD = 'precision highp float;\n'
const NOISE = 'uniform sampler2D uNoise; float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5) / 256.0).b; }\n'
// how much of what is far up the painted sky leaves to be seen at this pixel: the fresh sky says, the old one is near enough the same
const HIDDEN = 'uniform sampler2D uNew; uniform vec2 uShow; float open() { return 1.0 - texture2D(uNew, gl_FragCoord.xy / uShow).a; }\n'
// a little unevenness, or a smooth sky on eight bits shows stripes: a pattern that never repeats near itself, at no cost
const GRAIN = 'float grain() { return (fract(dot(gl_FragCoord.xy, vec2(0.7548776662, 0.5698402910))) - 0.5) / 255.0; }\n'

/**
 * The sky on the display: the last two painted skies, one fading into the other.
 *   uOld, uNew   the two skies. uMix: how far the new one has come in
 * With WET, rain or snow falls in front: two sheets of one tile of streaks or flakes, at two sizes and speeds.
 *   uFall        the tile. uRes: the size of the display. uLean: cosine and sine of how far the wind tips it. uInk: its colour
 *   uSheet[2]    per sheet: tiles to a pixel across (less than nought for snow) and down, how far it has fallen (in
 *                tiles), how strongly it shows
 */
export const SHOW = wet => HEAD + GRAIN + (wet ? '#define WET\n' : '') + `
uniform sampler2D uOld, uNew;
uniform float uMix;
varying vec2 vAt;
#ifdef WET
uniform sampler2D uFall; uniform vec2 uRes, uLean; uniform vec3 uInk; uniform vec4 uSheet[2];
#endif
void main() {
  vec3 col = mix(texture2D(uOld, vAt).rgb, texture2D(uNew, vAt).rgb, uMix);
#ifdef WET
  vec2 p = (vAt - 0.5) * uRes; p = vec2(p.x * uLean.x - p.y * uLean.y, p.x * uLean.y + p.y * uLean.x);
  float fall = 0.0, snow = step(uSheet[0].x, 0.0);
  for (int i = 0; i < 2; i++) {
    // snow wanders as it falls: every place in the picture pushes what passes it a little to one side
    float wave = fract(p.y * uSheet[i].y * 1.7 + p.x * uSheet[i].x * 2.3) - 0.5;
    fall += texture2D(uFall, vec2(p.x * uSheet[i].x + snow * wave * (0.5 - abs(wave)) * 0.19, p.y * uSheet[i].y + uSheet[i].z)).r * uSheet[i].w;
  }
  // a flake needs the more of its white the lighter the sky behind it is
  col += (uInk - col) * min(fall * (1.0 + snow * (2.4 * col.g - 0.3)), 1.0);
#endif
  gl_FragColor = vec4(col + grain(), 1.0);
}`

/**
 * A trail: a ribbon of corners (ribbons.js) on the layer where aircraft fly.
 *   aAt      where the corner is on the layer, east and north
 *   aLie     how far the corner is from the middle of the trail and half the gap between the two young lines, both in
 *            widths of the line; the lean: which side the trail is drawn out to (its sign) and how much (0 to 1); and
 *            how wide the line is, in lengths of the air (LENGTH in ribbons.js: what an aircraft flies in a second)
 *   aAir     how old the trail is here, in seconds, how strong, and how many pixels one such length covers there,
 *            along the trail or across it, whichever is fewer
 *   aLit     the light on it
 *   uView    the lens and the tilt: 1 / (half the width), 1 / (half the height), sine, cosine. uTurn: the camera's bearing
 */
export const TRAIL_CORNERS = `
attribute vec2 aAt; attribute vec4 aLie; attribute vec3 aAir; attribute vec3 aLit;
uniform vec4 uView; uniform vec2 uTurn;
varying vec4 vLie; varying vec3 vAir; varying vec3 vLit;
void main() {
  vLie = aLie; vAir = aAir; vLit = aLit;
  vec2 p = vec2(aAt.x * uTurn.x - aAt.y * uTurn.y, aAt.x * uTurn.y + aAt.y * uTurn.x);
  gl_Position = vec4(p.x * uView.x, (uView.w - p.y * uView.z) * uView.y, 0.0, uView.z + p.y * uView.w);
}`
/**
 * What is inside the ribbon. Close behind the aircraft, two fine lines that become one. As it ages the line turns
 * into a streak of thin cloud: denser along the side the wind keeps sharp, drawn out and frayed on the other, where
 * what falls out of it hangs in wisps; thick here and thin there; and gone where the air was dry, first in holes and
 * then altogether. Each part of it keeps the look it was born with (`born`), so nothing crawls along a trail, and
 * what it is made of has sizes of its own, lengths in the air, that do not grow with the trail: a wide old trail is
 * fine-grained, and never a string of beads. It is hidden where the painted sky has low cloud in front.
 *   uTrail   the scene's clock (seconds, started again every 102400), and the trail's own numbers in one: a whole
 *            number of which the last part, 0 to 199, picks its noise and the rest, in two hundreds, is how many
 *            eightieths of a length it grows by in a second; and as the fraction how long it lasts, in 1024ths of a second
 *   uShade   the shade on what is far up
 */
export const TRAIL = HEAD + NOISE + HIDDEN + `
uniform vec2 uTrail; uniform vec3 uShade;
varying vec4 vLie; varying vec3 vAir; varying vec3 vLit;
// three noises with one look
vec3 n2x(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5) / 256.0).rba; }
void main() {
  float age = vAir.x, lean = vLie.z, born = uTrail.x - age;
  float code = floor(uTrail.y), life = fract(uTrail.y) * 1024.0, fast = floor(code / 200.0), row = code - fast * 200.0 + 0.5;
  float old = smoothstep(10.0, 60.0, age), drawn = abs(lean) * old, way = lean < 0.0 ? -1.0 : 1.0;
  // Slowly along the trail: how damp the air was, how far the soft side reaches, how thick the trail is. Every pace
  // along a trail is such that the noise comes round when the clock starts again: 102400 times it is a multiple of 256.
  vec3 slow = n2x(vec2(born * 0.0125, row));
  // Where the air was dry a trail that would have stayed is taken away early, the more the older it is, so an old
  // trail is lengths of cloud with gaps between them; the trails that last longest only thin there, so that there is
  // always an old one to be seen. At the end of its time a trail gets fainter everywhere, and one that goes while it
  // is still a line gets finer as well and ends in a point.
  float spent = age / life, lost = smoothstep(0.42, 0.1, slow.x) * smoothstep(40.0, 120.0, life) * (1.0 - 0.6 * smoothstep(440.0, 540.0, life)) * smoothstep(0.08, 0.4, spent);
  float going = smoothstep(0.75, 0.93, spent), stays = (1.0 - going) * (1.0 - lost) * (1.0 - 0.6 * lost);
  float thin = 1.0 - 0.6 * going * (1.0 - old), u = vLie.x / thin;
  // the same again at a quicker pace, for the stretches of a trail that differ
  vec3 stretch = n2x(vec2(born * 0.05, row + 8.0));
  float thick = smoothstep(0.22, 0.78, 0.5 * (slow.z + stretch.z)), far = 0.5 * (slow.y + stretch.y);
  float one = u - vLie.y / thin, other = u + vLie.y / thin, line = 0.5 * (exp(-one * one) + exp(-other * other));
  // What it is made of, at three sizes that are lengths in the air and not shares of the trail, and lying closer in
  // some stretches than in others. Once the trail is wide, the larger wisps on its soft side slant back across it.
  // The pace of the trail itself (fast) is a whole number, so these paces keep to the rule above for the clock.
  float grown = vLie.w, beside = vLie.x * grown, back = max(beside * lean, 0.0) * (0.1 + 0.6 * slow.y) * smoothstep(1.0, 3.0, grown);
  float at = (born + (slow.x + slow.z - 1.0) * 26.0 + stretch.x * 7.0) * fast / 80.0;
  vec3 lump = n2x(vec2((at - back) * 0.2, row + 17.0 + beside * 0.2));
  float wisp = n2(vec2((at - back * 0.5) * 0.6, row + 43.0 + beside * 0.6)), fine = n2(vec2(at * 2.0, row + 101.0 + beside * 2.0));
  // each size shows only where it is more than a pixel or two in the picture
  float grain = 0.5 + (lump.x - 0.5) * 0.5 * smoothstep(1.5, 4.0, 5.0 * vAir.z) + (wisp - 0.5) * 0.42 * smoothstep(1.5, 4.0, 1.67 * vAir.z) + (fine - 0.5) * 0.3 * smoothstep(1.5, 4.0, 0.5 * vAir.z);
  // its middle strays a little, so that no edge of an old trail is a ruled line
  float v = u + (0.8 * stretch.x + 0.5 * lump.y - 0.65) * old, side = v * way, q = v / (side > 0.0 ? 1.0 + drawn * (0.2 + 1.1 * far) : 1.0 - 0.2 * drawn), sq = q * q;
  // the side the wind comes from stays sharp
  float bell = exp(-sq * (1.0 + 1.5 * sq * drawn * step(side, 0.0)));
  // It is eaten into from its edges, in some stretches hardly and in others deeply, most from the soft one and where
  // the air was dry, and in holes all over towards the end of its time.
  float eaten = old * ((0.12 + 0.4 * lump.z) * (1.0 + 0.8 * smoothstep(0.3, 1.2, abs(q))) + 0.4 * smoothstep(-0.6, 1.4, q * way) * abs(lean) + 1.9 * lost + 1.5 * smoothstep(0.42, 0.88, spent));
  float left = max(bell - eaten * (1.0 - grain) * 1.6, 0.0), streak = left * left / (left + 0.07) * (0.7 + 2.6 * thick);
  float veil = (1.0 - exp(-vAir.y * mix(line, streak, old) * stays)) * open();
  float shade = old * (0.12 + 0.3 * smoothstep(-0.5, 1.3, q * way) * abs(lean));
  gl_FragColor = vec4(mix(vLit, uShade, shade) * veil, veil);
}`

/**
 * Soft dots, for the aircraft and their lights: two triangles each.
 *   aSpot    a place in pixels from the top left, and aCorner times aSize pixels from there is the corner. ribbons.js
 *            gives every corner its own place and no size, so that a dot can be long and turned
 *   aCorner  where in the dot the corner is: -1 or 1 each way
 *   aInk     the colour, already multiplied by how solid it is; a dot that is not solid at all (0) is a light, and adds
 */
export const DOT_CORNERS = `
attribute vec2 aSpot, aCorner; attribute float aSize; attribute vec4 aInk;
uniform vec2 uRes;
varying vec2 vCorner; varying vec4 vInk;
void main() {
  vCorner = aCorner; vInk = aInk;
  vec2 at = (aSpot + aCorner * aSize) / uRes;
  gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}`
export const DOT = HEAD + HIDDEN + `
varying vec2 vCorner; varying vec4 vInk;
void main() {
  float far = dot(vCorner, vCorner);
  float f = vInk.a > 0.0 ? smoothstep(1.0, 0.35, sqrt(far)) : exp(-far * 3.2) - 0.04;
  gl_FragColor = vInk * max(f, 0.0) * open();
}`

/**
 * Frosted glass: inside a rounded rectangle, the blurred copies of the two skies, a little more saturated.
 *   aAt      a corner of the rectangle, 0 or 1 each way
 *   uPane    the rectangle in pixels: left, bottom, width, height. uRound: the radius of its corners, and how solid the glass is
 */
export const PANE_CORNERS = `
attribute vec2 aAt; uniform vec4 uPane; uniform vec2 uRes;
void main() { gl_Position = vec4((uPane.xy - 1.0 + aAt * (uPane.zw + 2.0)) / uRes * 2.0 - 1.0, 0.0, 1.0); }`
export const PANE = HEAD + GRAIN + `
uniform sampler2D uOld, uNew; uniform vec3 uShow; uniform vec4 uPane; uniform vec2 uRound;
void main() {
  vec2 uv = gl_FragCoord.xy / uShow.xy, mid = uPane.zw * 0.5, from = abs(gl_FragCoord.xy - uPane.xy - mid) - mid + uRound.x;
  float inside = clamp(0.5 - (length(max(from, 0.0)) + min(max(from.x, from.y), 0.0) - uRound.x), 0.0, 1.0) * uRound.y;
  vec3 col = mix(texture2D(uOld, uv).rgb, texture2D(uNew, uv).rgb, uShow.z);
  col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.3) + grain();
  gl_FragColor = vec4(col * inside, inside);
}`

/** A smaller copy of a picture: every pixel is the average of six by six looks, `uStep` apart. */
export const SMALLER = HEAD + `
uniform sampler2D uFrom; uniform vec2 uStep;
varying vec2 vAt;
void main() {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 6; y++) for (int x = 0; x < 6; x++) sum += texture2D(uFrom, vAt + (vec2(float(x), float(y)) - 2.5) * uStep);
  gl_FragColor = sum / 36.0;
}`
/** A picture blurred along one direction: thirteen looks `uStep` apart, weighted as a bell `uSpread` looks wide. */
export const BLUR = HEAD + `
uniform sampler2D uFrom; uniform vec2 uStep; uniform float uSpread;
varying vec2 vAt;
void main() {
  vec4 sum = vec4(0.0); float total = 0.0;
  for (int i = -6; i <= 6; i++) { float w = exp(-float(i * i) / (2.0 * uSpread * uSpread)); sum += texture2D(uFrom, vAt + float(i) * uStep) * w; total += w; }
  gl_FragColor = sum / total;
}`
