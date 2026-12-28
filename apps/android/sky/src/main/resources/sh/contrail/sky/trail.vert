attribute vec2 aAt; attribute vec4 aLie; attribute vec3 aAir; attribute vec3 aLit;
uniform vec4 uView; uniform vec2 uTurn;
varying vec4 vLie; varying vec3 vAir; varying vec3 vLit;
void main() {
  vLie = aLie; vAir = aAir; vLit = aLit;
  vec2 p = vec2(aAt.x * uTurn.x - aAt.y * uTurn.y, aAt.x * uTurn.y + aAt.y * uTurn.x);
  gl_Position = vec4(p.x * uView.x, (uView.w - p.y * uView.z) * uView.y, 0.0, uView.z + p.y * uView.w);
}
