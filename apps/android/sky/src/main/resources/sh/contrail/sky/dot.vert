attribute vec2 aSpot, aCorner; attribute float aSize; attribute vec4 aInk;
uniform vec2 uRes;
varying vec2 vCorner; varying vec4 vInk;
void main() {
  vCorner = aCorner; vInk = aInk;
  vec2 at = (aSpot + aCorner * aSize) / uRes;
  gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
}
