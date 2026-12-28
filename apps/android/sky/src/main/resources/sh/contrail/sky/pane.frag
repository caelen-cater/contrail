precision highp float;
float grain() { return (fract(dot(gl_FragCoord.xy, vec2(0.7548776662, 0.5698402910))) - 0.5) / 255.0; }

uniform sampler2D uOld, uNew; uniform vec3 uShow; uniform vec4 uPane; uniform vec2 uRound;
void main() {
  vec2 uv = gl_FragCoord.xy / uShow.xy, mid = uPane.zw * 0.5, from = abs(gl_FragCoord.xy - uPane.xy - mid) - mid + uRound.x;
  float inside = clamp(0.5 - (length(max(from, 0.0)) + min(max(from.x, from.y), 0.0) - uRound.x), 0.0, 1.0) * uRound.y;
  vec3 col = mix(texture2D(uOld, uv).rgb, texture2D(uNew, uv).rgb, uShow.z);
  col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.3) + grain();
  gl_FragColor = vec4(col * inside, inside);
}
