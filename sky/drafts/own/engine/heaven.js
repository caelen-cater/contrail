// What is behind the clouds: the sun, the moon, the stars and thin ice clouds.
export const HEAVEN = `
vec3 heavenTo(vec3 ray, vec3 back) {
  float turn = dot(ray, uKey), off = acos(clamp(turn, -1.0, 1.0));
  float disc = smoothstep(0.00505, 0.00445, off);
  back += disc * through(uHeight, dot(ray, uUp)) * uKeyLight * 60.0;
  return back;
}
`
