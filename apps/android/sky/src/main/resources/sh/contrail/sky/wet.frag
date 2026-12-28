precision highp float;
float grain() { return (fract(dot(gl_FragCoord.xy, vec2(0.7548776662, 0.5698402910))) - 0.5) / 255.0; }
#define WET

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
}
