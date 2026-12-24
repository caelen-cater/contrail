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
 *   uSheet[2]    per sheet: tiles to a pixel across and down, how far it has fallen (in tiles), how strongly it shows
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
  float fall = 0.0;
  for (int i = 0; i < 2; i++) fall += texture2D(uFall, vec2(p.x * uSheet[i].x, p.y * uSheet[i].y + uSheet[i].z)).r * uSheet[i].w;
  col += (uInk - col) * min(fall, 1.0);
#endif
  gl_FragColor = vec4(col + grain(), 1.0);
}`

/**
 * A trail: a ribbon of corners (ribbons.js) on the layer where aircraft fly.
 *   aAt      where the corner is on the layer, east and north
 *   aLie     which side (-1 or 1), half the ribbon's width, the width of the line and half the gap between the two
 *            young lines, the last three in pixels
 *   aAir     how old the trail is here, in seconds, how strong, and how many seconds the aircraft flew to one width of it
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
 * What is inside the ribbon. Close behind the aircraft, two fine lines that become one. The two whirls behind the
 * wings then wind round each other, and the line breaks into a chain of knots with thin necks between them; the
 * knots swell into lobes, each a little to one side, and the wind, which is not the same above and below, keeps one
 * edge of the trail sharp and draws the other out. Each part of it keeps the look it was born with (`born`), so
 * nothing crawls along a trail. Knots are about as long as the trail is wide, so as it spreads they have to grow:
 * they are kept at six sizes, each twice the last, and one fades into the next. It never wanders from its
 * line. It is hidden where the painted sky has low cloud in front.
 *   uTrail   the scene's clock (seconds, started again every 102400), the trail's own number
 *   uShade   the shade on what is far up
 */
export const TRAIL = HEAD + NOISE + HIDDEN + `
uniform vec2 uTrail; uniform vec3 uShade;
varying vec4 vLie; varying vec3 vAir; varying vec3 vLit;
// three noises with one look: how strong a knot is here, which side it leans to, how far its soft edge is drawn out
vec3 n2x(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5) / 256.0).rba; }
void main() {
  float age = vAir.x, w = vLie.z, born = uTrail.x - age, across = vLie.x * vLie.y;
  float one = (across - vLie.w) / w, other = (across + vLie.w) / w, line = 0.5 * (exp(-one * one) + exp(-other * other));
  float old = smoothstep(9.0, 46.0, age), older = smoothstep(50.0, 240.0, age);
  // Which two sizes of knot, and how far from the one to the other. Each size is twice the last, and the first is
  // such that the noise comes round when the clock starts again: 102400 times each of these paces is a multiple of 256.
  float size = clamp(log2(max(vAir.z, 0.1) / 0.5), 0.0, 4.999), small = floor(size), between = smoothstep(0.0, 1.0, size - small);
  float pace = 0.8 * pow(0.5, small), mark = uTrail.y + small * 17.0;
  vec3 knots = mix(n2x(vec2(born * pace, mark)), n2x(vec2(born * pace * 0.5, mark + 17.0)), between);
  float knot = smoothstep(0.16, 0.84, knots.x), v = across / w - (knots.y - 0.5) * 0.7 * old;
  v /= mix(1.0, 0.26 + 0.7 * knot, old);
  // the whole of it is uneven, as cotton is, at the size of the knots; and its soft edge reaches further at some knots than at others
  float cotton = mix(n2(vec2(born * pace * 1.9, mark + 9.0 + v * 0.9)), n2(vec2(born * pace * 0.95, mark + 26.0 + v * 0.9)), between);
  float lee = v > 0.0 ? 1.0 + older * (0.2 + 1.3 * knots.z) : 1.0;
  float lobe = exp(-v * v / (lee * lee)) * mix(1.0, (0.3 + 1.3 * knot) * (0.6 + 0.8 * cotton), old);
  float veil = (1.0 - exp(-vAir.y * mix(line, lobe, old))) * open();
  gl_FragColor = vec4(mix(uShade, vLit, 0.62 + 0.38 * min(1.0, mix(line, lobe, old))) * veil, veil);
}`

/**
 * Soft dots, for the aircraft and their lights: two triangles each.
 *   aSpot    the middle, in pixels from the top left. aCorner: which corner (-1 or 1 each way). aSize: the radius in pixels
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
