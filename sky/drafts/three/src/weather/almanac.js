// Where sun, moon, planets and stars stand, from the time and the place. Directions are those of the scene: x east, y up,
// z south. The formulae are the short ones of the Astronomical Almanac and of Standish's table for the planets: good to
// a few hundredths of a degree for the sun and the stars, and to a few tenths for the moon and the planets.
const RAD = Math.PI / 180, sin = a => Math.sin(a * RAD), cos = a => Math.cos(a * RAD), TILT = 23.4393
const spot = (lon, lat) => { const x = cos(lat) * cos(lon), y = cos(lat) * sin(lon), z = sin(lat); return [x, cos(TILT) * y - sin(TILT) * z, sin(TILT) * y + cos(TILT) * z] }   // from the ecliptic to the equator
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l) }

function sunIn(n) { const g = 357.528 + 0.9856003 * n; return 280.46 + 0.9856474 * n + 1.915 * sin(g) + 0.02 * sin(2 * g) }
function moonIn(n) {
  const T = n / 36525, s = (a, b) => sin(a + b * T)
  return [
    218.32 + 481267.881 * T + 6.29 * s(135, 477198.87) - 1.27 * s(259.3, -413335.36) + 0.66 * s(235.7, 890534.22) + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03),
    5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89) - 0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21),
    0.9508 + 0.0518 * cos(135 + 477198.87 * T) + 0.0095 * cos(259.3 - 413335.36 * T) + 0.0078 * cos(235.7 + 890534.22 * T) + 0.0028 * cos(269.9 + 954397.74 * T),   // how large the earth is seen from there: its parallax
  ]
}
// a, e, inclination, mean longitude, perihelion, node, and how each changes in a century; how bright at a distance of one, and its colour (B-V)
const EARTH = [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0, 35999.37244981, 0.32327364, 0]
const PLANETS = {
  venus: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255, 58517.81538729, 0.00268329, -0.27769418, -4.4, 0.8],
  mars: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 19140.30268499, 0.44441088, -0.29257343, -1.52, 1.4],
  jupiter: [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, 3034.74612775, 0.21252668, 0.20469106, -9.4, 0.8],
  saturn: [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, 1222.49362201, -0.41897216, -0.28867794, -8.9, 1.0],
}
function orbit([a, e, i, l, p, o, dl, dp, do_], T) {
  const node = o + do_ * T, near = p + dp * T, mean = l + dl * T - near; let E = mean + e / RAD * sin(mean)
  for (let k = 0; k < 5; k++) E += (mean - (E - e / RAD * sin(E))) / (1 - e * cos(E))
  const x = a * (cos(E) - e), y = a * Math.sqrt(1 - e * e) * sin(E), w = near - node
  const u = cos(w) * x - sin(w) * y, v = sin(w) * x + cos(w) * y
  return [cos(node) * u - sin(node) * v * cos(i), sin(node) * u + cos(node) * v * cos(i), v * sin(i)]
}

/** What the air lifts a body that is seen at this height, in degrees. */
const lift = high => high < -1.5 ? 0 : 1.02 / Math.tan((high + 10.3 / (high + 5.11)) * RAD) / 60

/**
 * The heavens at a moment.
 * @param {Date | number} date a date or milliseconds since 1970
 * @param {number} latitude degrees, north is positive
 * @param {number} longitude degrees, east is positive
 * @returns sun: { towards, height, bearing }; moon: the same, and `lit` (0 new, 1 full) and `north`, the direction of its
 * north, for the way its face is turned; its horns follow from where the sun is; `stars`: a matrix of nine numbers (column after
 * column) from the sky of the year 2000 to the scene; `planets`: [{ name, towards, bright, colour }]
 */
export function almanac(date, latitude, longitude) {
  const n = +date / 86400000 - 10957.5, T = n / 36525, turn = 280.46061837 + 360.98564736629 * n + longitude   // days and centuries since noon on 1 January 2000
  // From the equator's directions to those of the place.
  const here = ([x, y, z]) => { const ahead = x * cos(turn) + y * sin(turn), past = x * sin(turn) - y * cos(turn); return [-past, ahead * cos(latitude) + z * sin(latitude), ahead * sin(latitude) - z * cos(latitude)] }
  const seen = v => {
    const high = Math.asin(Math.max(-1, Math.min(1, v[1]))) / RAD, height = high + lift(high), flat = cos(height) / Math.max(1e-9, Math.hypot(v[0], v[2]))
    return { towards: [v[0] * flat, sin(height), v[2] * flat], height, bearing: (Math.atan2(v[0], -v[2]) / RAD + 360) % 360 }
  }
  const sunAt = spot(sunIn(n), 0), [lon, lat, parallax] = moonIn(n), moonAt = spot(lon, lat), moonHere = here(moonAt)
  moonHere[1] -= sin(parallax)   // it is near enough to stand lower from the ground than from the middle of the earth
  // The equinox has moved on since the year 2000, by 50 seconds of arc in a year along the ecliptic.
  const move = 1.39697 * T, before = (x, y, z) => { const e = [x, cos(TILT) * y + sin(TILT) * z, -sin(TILT) * y + cos(TILT) * z], u = [e[0] * cos(move) - e[1] * sin(move), e[0] * sin(move) + e[1] * cos(move), e[2]]; return here([u[0], cos(TILT) * u[1] - sin(TILT) * u[2], sin(TILT) * u[1] + cos(TILT) * u[2]]) }
  const we = orbit(EARTH, T)
  const planets = Object.entries(PLANETS).map(([name, of]) => {
    const it = orbit(of, T), way = it.map((v, i) => v - we[i]), far = Math.hypot(...way), out = Math.hypot(...it), [x, y, z] = way.map(v => v / far)
    return { name, ...seen(before(...[x, cos(TILT) * y - sin(TILT) * z, sin(TILT) * y + cos(TILT) * z])), bright: of[9] + 5 * Math.log10(far * out), colour: of[10] }
  })
  return {
    sun: seen(here(sunAt)),
    moon: { ...seen(unit(moonHere)), lit: (1 - (sunAt[0] * moonAt[0] + sunAt[1] * moonAt[1] + sunAt[2] * moonAt[2])) / 2, north: here([0, -sin(TILT), cos(TILT)]), wide: 0.2725 * parallax },
    stars: Float32Array.from([...before(1, 0, 0), ...before(0, 1, 0), ...before(0, 0, 1)]), planets,
  }
}
