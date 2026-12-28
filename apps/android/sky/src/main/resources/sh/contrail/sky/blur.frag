precision highp float;

uniform sampler2D uFrom; uniform vec2 uStep; uniform float uSpread;
varying vec2 vAt;
void main() {
  vec4 sum = vec4(0.0); float total = 0.0;
  for (int i = -6; i <= 6; i++) { float w = exp(-float(i * i) / (2.0 * uSpread * uSpread)); sum += texture2D(uFrom, vAt + float(i) * uStep) * w; total += w; }
  gl_FragColor = sum / total;
}
