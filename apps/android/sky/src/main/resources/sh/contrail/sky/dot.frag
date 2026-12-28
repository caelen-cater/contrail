precision highp float;
uniform sampler2D uNew; uniform vec2 uShow; float open() { return 1.0 - texture2D(uNew, gl_FragCoord.xy / uShow).a; }

varying vec2 vCorner; varying vec4 vInk;
void main() {
  float far = dot(vCorner, vCorner);
  float f = vInk.a > 0.0 ? smoothstep(1.0, 0.35, sqrt(far)) : exp(-far * 3.2) - 0.04;
  gl_FragColor = vInk * max(f, 0.0) * open();
}
