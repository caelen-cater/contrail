precision highp float;
uniform sampler2D uNoise; float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return texture2D(uNoise, (i + f + 0.5) / 256.0).b; }
uniform sampler2D uNew; uniform vec2 uShow; float open() { return 1.0 - texture2D(uNew, gl_FragCoord.xy / uShow).a; }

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
}
