/**
 * When the sun is up. The display knows its date and its time zone, and that is
 * enough for a rough place on the map: it should be dark outside when it is
 * dark on the wall.
 *
 * Latitude and longitude, in whole degrees.
 */
const PLACES = {
  Europe: `London 52 0, Dublin 53 -6, Lisbon 39 -9, Madrid 40 -4, Paris 49 2, Brussels 51 4, Amsterdam 52 5,
    Berlin 52 13, Zurich 47 9, Vienna 48 16, Rome 42 12, Prague 50 14, Budapest 48 19, Warsaw 52 21, Copenhagen 56 13,
    Oslo 60 11, Stockholm 59 18, Helsinki 60 25, Tallinn 59 25, Riga 57 24, Vilnius 55 25, Athens 38 24, Bucharest 44 26,
    Sofia 43 23, Belgrade 45 20, Kyiv 50 31, Istanbul 41 29, Moscow 56 38`,
  America: `St_Johns 48 -53, Halifax 45 -64, New_York 41 -74, Toronto 44 -79, Chicago 42 -88, Winnipeg 50 -97,
    Denver 40 -105, Edmonton 54 -113, Phoenix 33 -112, Los_Angeles 34 -118, Vancouver 49 -123, Anchorage 61 -150,
    Mexico_City 19 -99, Havana 23 -82, Puerto_Rico 18 -66, Panama 9 -80, Bogota 5 -74, Caracas 10 -67, Guayaquil -2 -80,
    Lima -12 -77, La_Paz -16 -68, Santiago -33 -71, Argentina/Buenos_Aires -35 -58, Montevideo -35 -56, Sao_Paulo -24 -47,
    Manaus -3 -60`,
  Asia: `Jerusalem 32 35, Beirut 34 36, Riyadh 25 47, Baghdad 33 44, Tehran 36 51, Dubai 25 55, Karachi 25 67,
    Kolkata 23 88, Calcutta 23 88, Colombo 7 80, Dhaka 24 90, Yangon 17 96, Bangkok 14 101, Ho_Chi_Minh 11 107,
    Jakarta -6 107, Singapore 1 104, Kuala_Lumpur 3 102, Manila 15 121, Hong_Kong 22 114, Taipei 25 122, Shanghai 31 121,
    Seoul 38 127, Tokyo 36 140, Almaty 43 77, Tashkent 41 69, Novosibirsk 55 83, Vladivostok 43 132`,
  Africa: `Casablanca 34 -8, Algiers 37 3, Tunis 37 10, Cairo 30 31, Lagos 6 3, Accra 6 0, Nairobi -1 37,
    Addis_Ababa 9 39, Johannesburg -26 28`,
  Australia: `Perth -32 116, Adelaide -35 139, Darwin -12 131, Brisbane -27 153, Sydney -34 151, Melbourne -38 145, Hobart -43 147`,
  Pacific: 'Honolulu 21 -158, Auckland -37 175',
  Atlantic: 'Reykjavik 64 -22',
}
/** For a zone that is not listed. Its longitude then follows from its clock. */
const LATITUDES = { Europe: 50, America: 38, Asia: 32, Africa: 5, Australia: -32, Pacific: -14, Atlantic: 35, Indian: -12 }

const UP = -.8         // how high the sun stands when its edge shows, in degrees
const NIGHT = -12      // and when only the stars are left
const degrees = Math.PI / 180

/**
 * The colours in sky.js belong to one model day, with the sun up from 6.1 to
 * 18.9. This is the hour of that day it is now, here.
 */
export function modelHour(date, zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const [latitude, longitude] = placeOf(zone, date)
  const day = (date - new Date(date.getFullYear(), 0, 1)) / 86_400_000
  const tilt = -23.44 * Math.cos((day + 11) / 365.25 * 2 * Math.PI)
  const noon = 12 - date.getTimezoneOffset() / 60 - longitude / 15

  /** How many hours from noon the sun passes a height. */
  const hoursTo = height => {
    const [h, l, t] = [height, latitude, tilt].map(angle => angle * degrees)
    const cosine = (Math.sin(h) - Math.sin(l) * Math.sin(t)) / (Math.cos(l) * Math.cos(t))
    return Math.acos(Math.min(1, Math.max(-1, cosine))) / degrees / 15
  }
  // Far north, in June and December, a day still gets its morning, evening and night, however short.
  const up = Math.min(10, Math.max(1.5, hoursTo(UP)))
  const night = Math.min(11.5, Math.max(up + .5, hoursTo(NIGHT)))

  const now = (date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600 - noon + 36) % 24 - 12
  const here = [-12, -night, -up, 0, up, night, 12]
  const model = [0, 5, 6.1, 12.5, 18.9, 20.1, 24]
  const i = here.findIndex((hour, i) => now < (here[i + 1] ?? Infinity))
  return model[i] + (now - here[i]) / (here[i + 1] - here[i]) * (model[i + 1] - model[i])
}

function placeOf(zone = '', date) {
  const [region, ...rest] = zone.split('/')
  const listed = PLACES[region]?.split(/,\s*/).map(place => place.split(' ')).find(([name]) => name === rest.join('/'))
  if (listed) return listed.slice(1).map(Number)
  const winterClock = Math.max(...[0, 6].map(month => new Date(date.getFullYear(), month, 1).getTimezoneOffset()))
  return [LATITUDES[region] ?? 40, winterClock / -4]
}
