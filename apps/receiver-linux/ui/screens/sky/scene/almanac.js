// What the sky is doing: where the sun and the moon really stand, how much of the moon is lit, which way the camera
// looks, and what the weather makes of the clouds. Everything here is worked out from the time, the place and the
// weather report, so that a display woken at any moment shows the sky of that moment.
// Angles are degrees in this file, bearings are counted from north through east.
import { CAMERA, HALF, towards } from './camera.js'

const RAD = Math.PI / 180
export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v))
export const mix = (a, b, t) => a + (b - a) * t
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const wrap = (v, by) => ((v % by) + by) % by
const half = a => wrap(a + 180, 360) - 180
const sin = a => Math.sin(a * RAD), cos = a => Math.cos(a * RAD)
/** Random numbers that are the same for the same seed. */
export const dice = seed => () => { let t = (seed += 0x6d2b79f5); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

// The low-precision formulae of the Astronomical Almanac: good to a fraction of a degree, which is a pixel or two here.
// `n` is days since noon on the first of January 2000, in Greenwich.
const equatorial = (lon, lat, n) => {
  const tilt = 23.439 - 0.0000004 * n
  return {
    ra: Math.atan2(cos(tilt) * cos(lat) * sin(lon) - sin(tilt) * sin(lat), cos(lat) * cos(lon)) / RAD,
    dec: Math.asin(sin(tilt) * cos(lat) * sin(lon) + cos(tilt) * sin(lat)) / RAD,
    lon,
  }
}
function sunOf(n) {
  const g = 357.528 + 0.9856003 * n
  return equatorial(280.46 + 0.9856474 * n + 1.915 * sin(g) + 0.02 * sin(2 * g), 0, n)
}
function moonOf(n) {
  const T = n / 36525, s = (a, b) => sin(a + b * T)
  const lon = 218.32 + 481267.881 * T + 6.29 * s(135, 477198.87) - 1.27 * s(259.3, -413335.36) + 0.66 * s(235.7, 890534.22) + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03)
  const lat = 5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89) - 0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21)
  return equatorial(lon, lat, n)
}

/** Where a body stands for somebody at a latitude, from how far it is north of the equator of the sky and how far past its highest point. */
function seen(lat, dec, past) {
  return {
    past, dec,
    height: Math.asin(clamp(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(past), -1, 1)) / RAD,
    bearing: wrap(Math.atan2(-cos(dec) * sin(past), sin(dec) * cos(lat) - cos(dec) * cos(past) * sin(lat)) / RAD, 360),
  }
}
/** How far from its highest point a body passes a height, 0 when it never gets that high and 180 when it never gets that low. */
function pastAt(lat, dec, height) {
  const c = (sin(height) - sin(lat) * sin(dec)) / (cos(lat) * cos(dec))
  return c >= 1 ? 0 : c <= -1 ? 180 : Math.acos(c) / RAD
}

// Two heavens. Both say where the sun and the moon are `s` seconds into their own count of time, and how many degrees
// a second the sun goes round.
/** The real one: seconds since 1970. */
function heavens(lat, lon) {
  const body = (of, drop) => s => {
    const n = s / 86400 - 10957.5, b = of(n), at = seen(lat, b.dec, half(280.46061837 + 360.98564736629 * n + lon - b.ra))
    at.height -= drop * cos(at.height)        // the moon is near enough to stand lower from the ground than from the middle of the earth
    return at
  }
  return { lat, pace: 360 / 86400, sun: body(sunOf, 0), moon: body(moonOf, 0.95) }
}
/**
 * The one of the previews: seconds into a model day. The sun is up from 6.1 to 18.9 and stands 64 degrees high at
 * 12.5, the night is as dark as nights get by 20.5: that is a day in spring, 34 degrees from the equator. The moon
 * follows the sun by as much as its phase says.
 */
function modelHeavens(south, phase) {
  const lat = south ? -34 : 34, dec = south ? -8 : 8
  const sunPast = s => half((s / 3600 - 12.5) * 15)
  return {
    lat, pace: 360 / 86400,
    sun: s => seen(lat, dec, sunPast(s)),
    moon: s => seen(lat, dec * Math.cos(2 * Math.PI * phase), half(sunPast(s) - phase * 360)),
  }
}

/** A height as it is seen: the air lifts what is near the horizon by about half a degree, which is why the sun is up while it is still 0.83 degrees under it. */
const lifted = height => height + 1.02 / Math.tan((Math.max(height, -1) + 10.3 / (Math.max(height, -1) + 5.11)) * RAD) / 60 * smooth(-5, -1, height)
/** How much of the moon is lit, 0 to 1, from how far it stands from the sun. */
const litOf = (sun, moon) => (1 - (sin(sun.dec) * sin(moon.dec) + cos(sun.dec) * cos(moon.dec) * cos(sun.past - moon.past))) / 2

// The camera. It may turn, and it turns so slowly that nobody sees it: never faster than 0.03 degrees a second.
//  - While the sun is low (LOW) the camera looks its way and keeps it a little left of the middle, in the gap between
//    the clock and the card, so that sunrise, sunset and the glow of both happen in the picture.
//  - While the sun is high the camera lets it go: it falls behind, up to SWING degrees, so that at midday it looks
//    across the light, where the sky is bluest and the clouds are lit from the side, and the sun comes back into the
//    picture from the right in the afternoon.
//  - At night it goes round by the half of the sky where the moon and the planets ride, back to where the sun will
//    come up. If the moon is up for long enough it turns to the moon and holds it in the same gap.
const LOW = [-6, 20]
const SWING = 110
const MOON = [6, 44, 50]     // the moon counts from this height; above the second it leaves the picture, above the third its bearing is not followed
const MOON_PACE = 0.018      // degrees a second the camera may turn for the moon
const NIGHT_PACE = 0.011     // and by itself at night

/** An arc that cannot be negative, whatever rounding makes of it. */
const arc = a => { const x = wrap(a, 360); return x > 330 ? x - 360 : x }

/** Where the moon is for the camera: its bearing, or, while it stands too high to be in the picture, a straight line between where it left and where it comes back. */
function moonBearing(sky, s, night) {
  const moon = sky.moon(s)
  if (moon.height <= MOON[1] || night.over <= 0) return moon.bearing
  const c1 = night.highest - night.over, c2 = night.highest + night.over, z1 = sky.moon(c1).bearing, z2 = sky.moon(c2).bearing
  const line = z1 + night.side * (arc(night.side * (night.peak - z1)) + arc(night.side * (z2 - night.peak))) * (s - c1) / (c2 - c1)
  return moon.bearing + smooth(MOON[1], MOON[2], moon.height) * half(line - moon.bearing)
}

/**
 * The bearing the camera looks along at a moment.
 * @param sky one of the two heavens
 * @param s seconds in its count of time
 * @param aside how far to the right of the sun the camera looks while it holds on to it
 */
function cameraBearing(sky, s, aside) {
  const { lat, pace } = sky
  // twice, because the sun does not keep quite the same pace all year
  const noonNear = at => { const first = at - sky.sun(at).past / pace; return first - sky.sun(first).past / pace }
  const noon = noonNear(s), top = sky.sun(noon), since = (s - noon) * pace
  const high = pastAt(lat, top.dec, LOW[1])

  if (Math.abs(since) < high) {
    const side = lat > top.dec ? 1 : -1, peak = side > 0 ? 180 : 0     // the sun goes round by the south, or by the north
    const t1 = noon - high / pace, t2 = noon + high / pace, a1 = sky.sun(t1).bearing, a2 = sky.sun(t2).bearing
    const round = high >= 180 ? 360 : arc(side * (peak - a1)) + arc(side * (a2 - peak))
    // near the top of the sky the sun's bearing swings round in minutes: the camera follows a straight line instead
    const line = a1 + side * round * (s - t1) / (t2 - t1)
    const swing = Math.min(SWING, 4 * Math.max(0, top.height - LOW[1])) * smooth(0, 1, 1 - Math.abs(since) / high)
    return wrap(line + aside - side * swing, 360)
  }

  // the noon that the night belongs to: the one before it
  const from = since >= 0 ? noon : noonNear(noon - 86400), day = since >= 0 ? top : sky.sun(from)
  const low = pastAt(lat, day.dec, LOW[0]), gone = (s - from) * pace
  if (gone <= low || gone >= 360 - low) return wrap(sky.sun(s).bearing + aside, 360)

  const side = lat > day.dec ? 1 : -1, peak = side > 0 ? 180 : 0
  const tN = from + low / pace, tD = from + (360 - low) / pace, long = tD - tN
  const a3 = sky.sun(tN).bearing, a4 = sky.sun(tD).bearing
  const wide = low <= 0 ? 0 : arc(side * (a3 - peak)) + arc(side * (peak - a4))
  // the long way round would be too fast in a short night: the camera then stays with the glow along the horizon
  const turn = wide / long <= NIGHT_PACE ? -side * wide : side * (360 - wide)
  const lineAt = t => a3 + turn * (t - tN) / long

  // the moon: from when it is up at night to when it is not, if that is long enough to turn to it and back
  const mid = (tN + tD) / 2, m0 = sky.moon(mid), moonPace = half(sky.moon(mid + 600).past - m0.past) / 600
  const highest = mid - m0.past / moonPace, up = pastAt(lat, m0.dec, MOON[0]) / moonPace
  const ta = Math.max(tN, highest - up), tb = Math.min(tD, highest + up)
  let swing = 0
  if (tb > ta) {
    const moonSide = lat > m0.dec ? 1 : -1
    const night = { highest, over: pastAt(lat, m0.dec, MOON[2]) / moonPace, side: moonSide, peak: moonSide > 0 ? 180 : 0 }
    // How far the moon is from the line, at 17 moments of its time. The two go round the sky in different ways, so
    // this is followed in steps too short to lose a whole turn: once from the start, the short way round at first
    // (`out`), and once from the end (`back`). A full moon stands straight across from the sun, and which way is
    // short is then decided a hair off the middle, so that rounding cannot change its mind.
    const STEPS = 16, step = (tb - ta) / STEPS, short = a => half(a - 1e-4) + 1e-4
    const apart = Array.from({ length: STEPS + 1 }, (_, i) => moonBearing(sky, ta + i * step, night) - lineAt(ta + i * step))
    const out = [short(apart[0])], back = []
    for (let i = 1; i <= STEPS; i++) out[i] = out[i - 1] + half(apart[i] - apart[i - 1])
    back[STEPS] = short(apart[STEPS])
    for (let i = STEPS - 1; i >= 0; i--) back[i] = back[i + 1] - half(apart[i + 1] - apart[i])
    // The camera turns to the moon and away from it only as fast as it may: the further apart, the slower. `come`
    // adds that up from the start and `go` from the end, each a share of the whole turn.
    const quick = a => MOON_PACE / Math.max(Math.abs(a), 4)
    const sums = far => {
      const come = [0], go = []
      for (let i = 1; i <= STEPS; i++) come[i] = come[i - 1] + (quick(far[i - 1]) + quick(far[i])) / 2 * step
      go[STEPS] = 0
      for (let i = STEPS - 1; i >= 0; i--) go[i] = go[i + 1] + (quick(far[i]) + quick(far[i + 1])) / 2 * step
      return {
        come: (i, f) => come[i] + (quick(far[i]) * f + (quick(far[i + 1]) - quick(far[i])) * f * f / 2) * step,
        go: (i, f) => go[i + 1] + (quick(far[i + 1]) * (1 - f) + (quick(far[i]) - quick(far[i + 1])) * (1 - f) * (1 - f) / 2) * step,
        all: come[STEPS], steps: come,
      }
    }
    const outward = sums(out), homeward = sums(back)
    const at = clamp((s - ta) / step, 0, STEPS), i = Math.min(STEPS - 1, Math.floor(at)), f = at - i
    // Does it get all the way? Only then, and only while it is with the moon, may the count change from `out` to
    // `back`: the two are then the same bearing.
    let arrives = smooth(0.03, 0.12, litOf(sky.sun(mid), m0)) >= 1 && outward.all >= 1
    if (arrives) {
      const k = Math.min(STEPS - 1, outward.steps.findIndex(v => v > 1) - 1), a = quick(out[k]), d = quick(out[k + 1]) - a, rest = (1 - outward.steps[k]) / step
      const g = clamp(Math.abs(d) < 1e-12 ? rest / a : (Math.sqrt(a * a + 2 * d * rest) - a) / d)
      arrives = homeward.go(k, g) >= 1
    }
    if (arrives) {
      const there = outward.come(i, f) >= 1
      swing = there ? Math.min(1, homeward.go(i, f)) * mix(back[i], back[i + 1], f) : outward.come(i, f) * mix(out[i], out[i + 1], f)
    } else swing = smooth(0.03, 0.12, litOf(sky.sun(mid), m0)) * Math.min(1, outward.come(i, f), outward.go(i, f)) * mix(out[i], out[i + 1], f)
  }
  return wrap(lineAt(s) + aside + swing, 360)
}

// Where a time zone is, near enough for dawn and dusk: latitude and longitude in whole degrees, old names included. A
// zone that is not listed gets the latitude of its region, and its longitude from its clock.
const TOWNS = {
  Europe: [50, 'London 52 0,Dublin 53 -6,Lisbon 39 -9,Madrid 40 -4,Paris 49 2,Brussels 51 4,Amsterdam 52 5,Berlin 52 13,Zurich 47 9,Vienna 48 16,Rome 42 12,Prague 50 14,Budapest 48 19,Warsaw 52 21,Copenhagen 56 13,Oslo 60 11,Stockholm 59 18,Helsinki 60 25,Tallinn 59 25,Riga 57 24,Vilnius 55 25,Athens 38 24,Bucharest 44 26,Sofia 43 23,Belgrade 45 20,Kyiv 50 31,Kiev 50 31,Istanbul 41 29,Moscow 56 38'],
  America: [38, 'St_Johns 48 -53,Halifax 45 -64,New_York 41 -74,Toronto 44 -79,Chicago 42 -88,Winnipeg 50 -97,Denver 40 -105,Edmonton 54 -113,Phoenix 33 -112,Los_Angeles 34 -118,Vancouver 49 -123,Anchorage 61 -150,Mexico_City 19 -99,Havana 23 -82,Puerto_Rico 18 -66,Panama 9 -80,Bogota 5 -74,Caracas 10 -67,Guayaquil -2 -80,Lima -12 -77,La_Paz -16 -68,Santiago -33 -71,Argentina/Buenos_Aires -35 -58,Buenos_Aires -35 -58,Montevideo -35 -56,Sao_Paulo -24 -47,Manaus -3 -60'],
  Asia: [32, 'Jerusalem 32 35,Beirut 34 36,Riyadh 25 47,Baghdad 33 44,Tehran 36 51,Dubai 25 55,Karachi 25 67,Kolkata 23 88,Calcutta 23 88,Kathmandu 28 85,Katmandu 28 85,Colombo 7 80,Dhaka 24 90,Dacca 24 90,Yangon 17 96,Rangoon 17 96,Bangkok 14 101,Ho_Chi_Minh 11 107,Saigon 11 107,Jakarta -6 107,Singapore 1 104,Kuala_Lumpur 3 102,Manila 15 121,Hong_Kong 22 114,Taipei 25 122,Shanghai 31 121,Seoul 38 127,Tokyo 36 140,Almaty 43 77,Tashkent 41 69,Novosibirsk 55 83,Vladivostok 43 132'],
  Africa: [5, 'Casablanca 34 -8,Algiers 37 3,Tunis 37 10,Cairo 30 31,Lagos 6 3,Accra 6 0,Nairobi -1 37,Addis_Ababa 9 39,Johannesburg -26 28'],
  Australia: [-32, 'Perth -32 116,Adelaide -35 139,Darwin -12 131,Brisbane -27 153,Sydney -34 151,Melbourne -38 145,Hobart -43 147'],
  Pacific: [-14, 'Honolulu 21 -158,Auckland -37 175'], Atlantic: [35, 'Reykjavik 64 -22'], Indian: [-12, ''],
}
/** A rough place for the display's time zone. */
export function placeOfZone(date, zone) {
  if (zone === undefined) try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '' } catch { zone = '' }
  const [region, ...rest] = zone.split('/'), [latitude, towns] = TOWNS[region] ?? [40, '']
  const listed = rest.length ? towns.split(',').map(town => town.split(' ')).find(([name]) => name === rest.join('/')) : null
  if (listed) return { lat: Number(listed[1]), lon: Number(listed[2]) }
  const winter = Math.max(...[0, 6].map(month => new Date(date.getFullYear(), month, 1).getTimezoneOffset()))
  return { lat: latitude, lon: winter / -4 }
}

/** Open-Meteo's weather codes, as amounts from 0 to 1. */
function wet(code) {
  const heavy = (lo, mid, hi, a, b, c) => (code === lo ? a : code === mid ? b : code === hi ? c : 0)
  return {
    rain: heavy(51, 53, 55, 0.2, 0.32, 0.45) || heavy(61, 63, 65, 0.45, 0.7, 1) || heavy(80, 81, 82, 0.5, 0.75, 1) || (code === 66 ? 0.5 : code === 67 ? 0.8 : code >= 95 ? 0.85 : 0),
    snow: heavy(71, 73, 75, 0.4, 0.7, 1) || (code === 77 ? 0.4 : code === 85 ? 0.6 : code === 86 ? 1 : 0),
    fog: code === 45 || code === 48 ? 1 : 0,
    storm: code >= 95 ? 1 : 0,
  }
}

/** The fair weather of a day without a report: one set of numbers for the day and the place. */
function fairOf(day, spot) {
  const roll = dice((Math.imul(day, 2654435761) ^ spot) >>> 0)
  return { cover: 0.1 + roll() * 0.32, high: 0.25 + roll() * 0.55, wind: 6 + roll() * 16, from: roll() * 360, veer: 10 + roll() * 40, jet: 0.6 + roll() * 0.8 }
}

/**
 * Where in the width of the picture the low sun is held when nobody has said where the face leaves a gap: left of
 * the middle, where the face of this screen leaves one between its date and its card (at 16:9, from 0.37 to 0.47).
 */
export const gapOf = aspect => clamp(0.5 - 0.145 / aspect, 0.4, 0.44)

/**
 * The sky for a moment.
 * @param world what the bench hands a scene: now, hour, place, weather
 * @param aspect the width of the picture over its height
 * @param hold where in the width of the picture the low sun and the moon are held, 0 to 1: the gap the face leaves
 */
export function skyOf(world, aspect = 16 / 9, hold = gapOf(aspect)) {
  const now = world.now ?? new Date(), model = Number.isFinite(world.hour)
  const place = world.place && Number.isFinite(world.place.lat) && Number.isFinite(world.place.lon) ? world.place : placeOfZone(now)
  const south = place.lat < 0
  // in a preview the date still decides the phase of the moon, taken at noon so that a picture can be taken twice
  const n = (model ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime() : now.getTime()) / 86_400_000 - 10957.5
  const phase = wrap(moonOf(n).lon - sunOf(n).lon, 360) / 360            // 0 new, 0.5 full
  const sky = model ? modelHeavens(south, phase) : heavens(clamp(place.lat, -89, 89), place.lon)
  const s = model ? wrap(world.hour, 24) * 3600 : now.getTime() / 1000
  const sun = sky.sun(s), moon = sky.moon(s)
  const aside = Math.atan((0.5 - hold) * 2 * HALF * aspect * CAMERA[1]) / RAD
  const bearing = cameraBearing(sky, s, aside)
  const dirOf = body => towards((body.bearing - bearing) * RAD, lifted(body.height) * RAD)

  // one number for the place, which picks the flights, and one for the day and the place, which is the fair weather of
  // a day without a report. A preview always gets the same day, so that a picture can be taken twice.
  const spot = (Math.imul(Math.round(place.lat) + 90, 40503) ^ Math.imul(Math.round(place.lon) + 180, 9973)) >>> 0
  const local = now.getTime() / 86_400_000 - now.getTimezoneOffset() / 1440, day = Math.floor(local), into = (local - day) * 24
  let fair = fairOf(model ? 2017 : day, spot)
  if (!model && into < 1) {
    // a new day does not change the sky at a stroke: yesterday's weather becomes today's over the first hour
    const was = fairOf(day - 1, spot), t = smooth(0, 1, into)
    fair = Object.fromEntries(Object.keys(fair).map(key => [key, key === 'from' ? was.from + half(fair.from - was.from) * t : mix(was[key], fair[key], t)]))
  }

  const report = world.weather, code = report?.code ?? -1
  const total = !report ? fair.cover : Number.isFinite(report.cloud) && code <= 3 ? clamp(report.cloud / 100) : code === 0 ? 0.03 : code === 1 ? 0.2 : code === 2 ? 0.5 : 1
  const falls = report ? wet(code) : { rain: 0, snow: 0, fog: 0, storm: 0 }
  const closed = report ? Math.max(smooth(0.72, 0.97, total), code >= 45 ? 1 : 0) : 0
  const speed = report?.wind?.speed ?? fair.wind, from = report?.wind?.from ?? fair.from
  // wind is named for where it comes from, and goes the other way
  const blow = angle => [-sin(angle), -cos(angle)]
  // The air up where aircraft fly goes by the day and not by the report: a trail is laid out along that wind from its
  // aircraft to its far end, and a report that turned it would swing every trail in the sky at once.
  const low = blow(from), high = blow(fair.from + fair.veer)
  const drift = 0.0016 + Math.min(60, speed) * 0.00013, stream = 0.0011 * fair.jet

  return {
    sun: { height: lifted(sun.height), bearing: sun.bearing, dir: dirOf(sun), rising: sun.past < 0 },
    moon: { height: lifted(moon.height), bearing: moon.bearing, dir: dirOf(moon), phase, lit: litOf(sun, moon) },
    camera: { bearing, turn: [cos(bearing), sin(bearing)] },
    /** The bearing the camera will have so many seconds from now, for whatever is laid out ahead of time. */
    bearingIn: model ? () => bearing : seconds => cameraBearing(sky, s + seconds, aside),
    // how far the stars have turned (the hour of the stars, as an angle) and the latitude they are seen from
    stars: [model ? wrap(n * 360.98564736629 + world.hour * 15, 360) : wrap(280.46061837 + 360.98564736629 * n + place.lon, 360), sky.lat],
    south, spot,
    key: `${model ? `h${world.hour}` : 'r'}|${place.lat}|${place.lon}|${hold.toFixed(3)}`,      // what a thing laid out for this sky may be kept under
    cover: closed > 0.5 ? 1 : total,                    // how much of the sky the heap clouds take
    closed,                                             // 1 under a sky with no gaps
    high: fair.high * (1 - closed) * (report && code === 0 && total < 0.1 ? 0.45 : 1),      // thin cloud far up
    ...falls,
    wind: [low[0] * drift, low[1] * drift],             // what the low clouds move by, east and north, in layer units a second
    stream: [high[0] * stream, high[1] * stream],       // and the air at the height where aircraft fly
    damp: clamp(0.35 + fair.cover * 0.5 + fair.high * 0.3),    // how long a trail lasts up there, for the same reason
  }
}

// for the checks, which follow the camera through whole days
export const _camera = { heavens, modelHeavens, cameraBearing, lifted }
