precision highp float;

uniform sampler2D uFrom; uniform vec2 uStep;
varying vec2 vAt;
void main() {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 6; y++) for (int x = 0; x < 6; x++) sum += texture2D(uFrom, vAt + (vec2(float(x), float(y)) - 2.5) * uStep);
  gl_FragColor = sum / 36.0;
}
