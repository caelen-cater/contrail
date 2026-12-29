// Thin ice clouds, drawn once as a picture that repeats: threads that a slow wind has combed and bent.
import { flat, into, program, texture, whole, WHOLE } from '../gl.js'

export function makeIce(gl, size = 1024) {
  const picture = texture(gl, { width: size, format: 'rgba8', levels: true, repeat: true, sharp: 8 })
  const pass = program(gl, WHOLE, `
    in vec2 uv;
    layout(location = 0) out vec4 cirrus;
    float hash(ivec2 p) { uvec2 q = uvec2(p) * uvec2(1597334673u, 3812015801u); uint n = (q.x ^ q.y) * 1597334673u; return float(n >> 8) / 16777216.0; }
    float value(vec2 p, ivec2 n) {
      vec2 i = floor(p), f = p - i; f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); ivec2 a = ivec2(i);
      #define AT(x, y) hash(((a + ivec2(x, y)) % n + n) % n + n * 31)
      return mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y);
    }
    float hills(vec2 p, ivec2 n, int many, float keep) { float s = 0.0, w = 1.0, all = 0.0; for (int i = 0; i < many; i++) { s += w * value(p * vec2(n), n); all += w; w *= keep; n *= 2; p += 0.37; } return s / all; }
    void main() {
      vec2 at = uv;
      vec2 bend = vec2(hills(at + 0.13, ivec2(3), 4, 0.5), hills(at + 0.71, ivec2(3), 4, 0.5)) - 0.5;
      at += bend * vec2(0.10, 0.085);
      float threads = 0.0, w = 0.55;
      ivec2 n = ivec2(3, 26);
      vec2 p = at;
      for (int i = 0; i < 4; i++) { threads += w * hills(p, n, 3, 0.55); n *= 2; w *= 0.55; p += bend * 0.02; }
      float where = hills(uv + bend * 0.16 + 0.31, ivec2(4, 5), 5, 0.52);
      float thickness = smoothstep(0.45, 0.78, where) * pow(smoothstep(0.38, 1.05, threads), 1.4);
      cirrus = vec4(thickness, where, threads, 1.0);
    }`, 'ice')
  return { picture, make() { flat(gl); into(gl, picture); pass.use(); whole(gl); picture.mips(); pass.forget() } }
}
