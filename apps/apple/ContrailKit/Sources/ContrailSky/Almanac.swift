import Foundation

/// What a sky is made for.
public struct SkyWorld: Equatable, Sendable {
    public struct Place: Equatable, Sendable {
        public var lat: Double, lon: Double
        public init(lat: Double, lon: Double) {
            self.lat = lat
            self.lon = lon
        }
    }

    public struct Weather: Equatable, Sendable {
        /// The WMO weather code.
        public var code: Int
        /// Per cent of the sky that is covered.
        public var cloud: Double?
        /// km/h, and the direction it comes from in degrees.
        public var windSpeed: Double?, windFrom: Double?
        public init(code: Int, cloud: Double? = nil, windSpeed: Double? = nil, windFrom: Double? = nil) {
            self.code = code
            self.cloud = cloud
            self.windSpeed = windSpeed
            self.windFrom = windFrom
        }
    }

    public var now: Date
    /// An hour of a model day, with the sun up from 6.1 to 18.9, in place of the time. For pictures.
    public var hour: Double?
    public var place: Place?
    /// Nothing means nobody knows: fair weather that is not the same every day.
    public var weather: Weather?

    public init(now: Date = Date(), hour: Double? = nil, place: Place? = nil, weather: Weather? = nil) {
        self.now = now
        self.hour = hour
        self.place = place
        self.weather = weather
    }
}

/// Where the sun and the moon stand, how much of the moon is lit, which way the camera looks, and what the weather makes
/// of the clouds. Everything is worked out from the time, the place and the report, so a display woken at any moment
/// shows the sky of that moment. Angles are degrees here, and bearings are counted from north through east.
struct Sky {
    struct Body { var height: Double, bearing: Double, direction: Vector3 }

    var sun: Body, isRising: Bool
    /// `phase` is 0 when new and 0.5 when full, and `lit` how much of the moon is.
    var moon: Body, phase: Double, lit: Double
    var bearing: Double, turn: Vector2
    /// The bearing the camera will have so many seconds from now.
    var bearingIn: (Double) -> Double
    /// How far the stars have turned, and the latitude they are seen from.
    var stars: Vector2
    /// Picks the flights of this place.
    var spot: UInt32
    var key: String
    /// How much of the sky the heaps take, how closed it is, and how much thin cloud there is far up.
    var cover: Double, closed: Double, high: Double
    var rain: Double, snow: Double, fog: Double, storm: Double
    /// What the low clouds move by, east and north, in layer units a second, and the air where aircraft fly.
    var wind: Vector2, stream: Vector2
    /// How long a trail lasts up there.
    var damp: Double
}

/// A body as it is seen: how far past its highest point, how far north of the equator of the sky, how high, and where.
private struct Seen { var past: Double, dec: Double, height: Double, bearing: Double }

// The low-precision formulae of the Astronomical Almanac: good to a fraction of a degree, which is a pixel or two here.
// `n` is days since noon on the first of January 2000, in Greenwich.
private func equatorial(_ lon: Double, _ lat: Double, _ n: Double) -> (ra: Double, dec: Double, lon: Double) {
    let tilt = 23.439 - 0.0000004 * n
    return (
        atan2(cosine(tilt) * cosine(lat) * sine(lon) - sine(tilt) * sine(lat), cosine(lat) * cosine(lon)) / radian,
        asin(sine(tilt) * cosine(lat) * sine(lon) + cosine(tilt) * sine(lat)) / radian, lon
    )
}

private func sunOf(_ n: Double) -> (ra: Double, dec: Double, lon: Double) {
    let g = 357.528 + 0.9856003 * n
    return equatorial(280.46 + 0.9856474 * n + 1.915 * sine(g) + 0.02 * sine(2 * g), 0, n)
}

private func moonOf(_ n: Double) -> (ra: Double, dec: Double, lon: Double) {
    let T = n / 36525
    func s(_ a: Double, _ b: Double) -> Double { sine(a + b * T) }
    var lon = 218.32 + 481267.881 * T + 6.29 * s(135, 477198.87) - 1.27 * s(259.3, -413335.36)
    lon += 0.66 * s(235.7, 890534.22) + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03)
    var lat = 5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89)
    lat += -0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21)
    return equatorial(lon, lat, n)
}

/// Where a body stands for somebody at a latitude.
private func seen(_ lat: Double, _ dec: Double, _ past: Double) -> Seen {
    let height = asin(clamp(sine(lat) * sine(dec) + cosine(lat) * cosine(dec) * cosine(past), -1, 1)) / radian
    let bearing = atan2(-cosine(dec) * sine(past), sine(dec) * cosine(lat) - cosine(dec) * cosine(past) * sine(lat)) / radian
    return Seen(past: past, dec: dec, height: height, bearing: wrap(bearing, 360))
}

/// How far from its highest point a body passes a height: 0 when it never gets that high, 180 when it never gets that low.
private func pastAt(_ lat: Double, _ dec: Double, _ height: Double) -> Double {
    let c = (sine(height) - sine(lat) * sine(dec)) / (cosine(lat) * cosine(dec))
    return c >= 1 ? 0 : c <= -1 ? 180 : acos(c) / radian
}

/// Where the sun and the moon are, some seconds into a count of time.
private struct Heavens {
    let lat: Double
    /// How many degrees a second the sun goes round.
    let pace = 360.0 / 86400
    let sun: (Double) -> Seen
    let moon: (Double) -> Seen

    /// The real one: seconds since 1970.
    init(lat: Double, lon: Double) {
        self.lat = lat
        func body(_ of: @escaping (Double) -> (ra: Double, dec: Double, lon: Double), _ drop: Double) -> (Double) -> Seen {
            { s in
                let n = s / 86400 - 10957.5, b = of(n)
                var at = seen(lat, b.dec, half(280.46061837 + 360.98564736629 * n + lon - b.ra))
                // The moon is near enough to stand lower from the ground than from the middle of the earth.
                at.height -= drop * cosine(at.height)
                return at
            }
        }
        sun = body(sunOf, 0)
        moon = body(moonOf, 0.95)
    }

    /// The one of the pictures: seconds into a model day, a day in spring, 34 degrees from the equator.
    init(isSouth: Bool, phase: Double) {
        let lat = isSouth ? -34.0 : 34.0, dec = isSouth ? -8.0 : 8.0
        self.lat = lat
        func sunPast(_ s: Double) -> Double { half((s / 3600 - 12.5) * 15) }
        sun = { seen(lat, dec, sunPast($0)) }
        moon = { seen(lat, dec * cos(2 * Double.pi * phase), half(sunPast($0) - phase * 360)) }
    }
}

/// A height as it is seen: the air lifts what is near the horizon by about half a degree.
private func lifted(_ height: Double) -> Double {
    height + 1.02 / tan((max(height, -1) + 10.3 / (max(height, -1) + 5.11)) * radian) / 60 * smooth(-5, -1, height)
}

private func litOf(_ sun: Seen, _ moon: Seen) -> Double {
    (1 - (sine(sun.dec) * sine(moon.dec) + cosine(sun.dec) * cosine(moon.dec) * cosine(sun.past - moon.past))) / 2
}

// The camera turns so slowly that nobody sees it: never faster than 0.03 degrees a second. While the sun is low it looks
// its way and keeps it a little left of the middle. While the sun is high it lets it go, so that at midday it looks
// across the light, where the sky is bluest. At night it goes round by the half of the sky where the moon rides, and
// turns to the moon if that is up for long enough.
private let low = (from: -6.0, to: 20.0)
private let swingMost = 110.0
private let moonHeights = (6.0, 44.0, 50.0)
private let moonPace = 0.018, nightPace = 0.011

/// An arc that cannot be negative, whatever rounding makes of it.
private func arc(_ angle: Double) -> Double {
    let x = wrap(angle, 360)
    return x > 330 ? x - 360 : x
}

private struct Night { var highest: Double, over: Double, side: Double, peak: Double }

/// Where the moon is for the camera: its bearing, or, while it stands too high to be in the picture, a straight line
/// between where it left and where it comes back.
private func moonBearing(_ sky: Heavens, _ s: Double, _ night: Night) -> Double {
    let moon = sky.moon(s)
    if moon.height <= moonHeights.1 || night.over <= 0 { return moon.bearing }
    let c1 = night.highest - night.over, c2 = night.highest + night.over, z1 = sky.moon(c1).bearing, z2 = sky.moon(c2).bearing
    let round = arc(night.side * (night.peak - z1)) + arc(night.side * (z2 - night.peak))
    let line = z1 + night.side * round * (s - c1) / (c2 - c1)
    return moon.bearing + smooth(moonHeights.1, moonHeights.2, moon.height) * half(line - moon.bearing)
}

/// The bearing the camera looks along at a moment. `aside` is how far to the right of the sun it looks while it holds on
/// to it.
private func cameraBearing(_ sky: Heavens, _ s: Double, _ aside: Double) -> Double {
    let lat = sky.lat, pace = sky.pace
    // Twice, because the sun does not keep quite the same pace all year.
    func noonNear(_ at: Double) -> Double {
        let first = at - sky.sun(at).past / pace
        return first - sky.sun(first).past / pace
    }
    let noon = noonNear(s), top = sky.sun(noon), since = (s - noon) * pace
    let high = pastAt(lat, top.dec, low.to)

    if abs(since) < high {
        let side = lat > top.dec ? 1.0 : -1.0, peak = side > 0 ? 180.0 : 0
        let t1 = noon - high / pace, t2 = noon + high / pace, a1 = sky.sun(t1).bearing, a2 = sky.sun(t2).bearing
        let round = high >= 180 ? 360 : arc(side * (peak - a1)) + arc(side * (a2 - peak))
        // Near the top of the sky the sun's bearing swings round in minutes: the camera follows a straight line instead.
        let line = a1 + side * round * (s - t1) / (t2 - t1)
        let swing = min(swingMost, 4 * max(0, top.height - low.to)) * smooth(0, 1, 1 - abs(since) / high)
        return wrap(line + aside - side * swing, 360)
    }

    // The noon that the night belongs to: the one before it.
    let from = since >= 0 ? noon : noonNear(noon - 86400), day = since >= 0 ? top : sky.sun(from)
    let dusk = pastAt(lat, day.dec, low.from), gone = (s - from) * pace
    if gone <= dusk || gone >= 360 - dusk { return wrap(sky.sun(s).bearing + aside, 360) }

    let side = lat > day.dec ? 1.0 : -1.0, peak = side > 0 ? 180.0 : 0
    let tN = from + dusk / pace, tD = from + (360 - dusk) / pace, long = tD - tN
    let a3 = sky.sun(tN).bearing, a4 = sky.sun(tD).bearing
    let wide = dusk <= 0 ? 0 : arc(side * (a3 - peak)) + arc(side * (peak - a4))
    // The long way round would be too fast in a short night: the camera then stays with the glow along the horizon.
    let turn = wide / long <= nightPace ? -side * wide : side * (360 - wide)
    func lineAt(_ t: Double) -> Double { a3 + turn * (t - tN) / long }

    // The moon: from when it is up at night to when it is not, if that is long enough to turn to it and back.
    let mid = (tN + tD) / 2, m0 = sky.moon(mid), pastPace = half(sky.moon(mid + 600).past - m0.past) / 600
    let highest = mid - m0.past / pastPace, up = pastAt(lat, m0.dec, moonHeights.0) / pastPace
    let ta = max(tN, highest - up), tb = min(tD, highest + up)
    var swing = 0.0
    if tb > ta {
        let moonSide = lat > m0.dec ? 1.0 : -1.0
        let night = Night(highest: highest, over: pastAt(lat, m0.dec, moonHeights.2) / pastPace, side: moonSide, peak: moonSide > 0 ? 180 : 0)
        // How far the moon is from the line, at 17 moments of its time. The two go round the sky in different ways, so
        // this is followed in steps too short to lose a whole turn: once from the start, the short way round at first
        // (`out`), and once from the end (`back`). A full moon stands straight across from the sun, and which way is
        // short is then decided a hair off the middle, so that rounding cannot change its mind.
        let steps = 16, step = (tb - ta) / Double(steps)
        func short(_ angle: Double) -> Double { half(angle - 1e-4) + 1e-4 }
        let apart = (0...steps).map { i -> Double in
            let t = ta + Double(i) * step
            return moonBearing(sky, t, night) - lineAt(t)
        }
        var out = [Double](repeating: 0, count: steps + 1), back = out
        out[0] = short(apart[0])
        for i in 1...steps { out[i] = out[i - 1] + half(apart[i] - apart[i - 1]) }
        back[steps] = short(apart[steps])
        for i in stride(from: steps - 1, through: 0, by: -1) { back[i] = back[i + 1] - half(apart[i + 1] - apart[i]) }
        // The camera turns to the moon and away from it only as fast as it may: the further apart, the slower. `come`
        // adds that up from the start and `go` from the end, each a share of the whole turn.
        func quick(_ angle: Double) -> Double { moonPace / max(abs(angle), 4) }
        struct Sums { var far: [Double], come: [Double], go: [Double] }
        func sums(_ far: [Double]) -> Sums {
            var come = [Double](repeating: 0, count: steps + 1), go = come
            for i in 1...steps { come[i] = come[i - 1] + (quick(far[i - 1]) + quick(far[i])) / 2 * step }
            for i in stride(from: steps - 1, through: 0, by: -1) { go[i] = go[i + 1] + (quick(far[i]) + quick(far[i + 1])) / 2 * step }
            return Sums(far: far, come: come, go: go)
        }
        func come(_ it: Sums, _ i: Int, _ f: Double) -> Double {
            it.come[i] + (quick(it.far[i]) * f + (quick(it.far[i + 1]) - quick(it.far[i])) * f * f / 2) * step
        }
        func go(_ it: Sums, _ i: Int, _ f: Double) -> Double {
            it.go[i + 1] + (quick(it.far[i + 1]) * (1 - f) + (quick(it.far[i]) - quick(it.far[i + 1])) * (1 - f) * (1 - f) / 2) * step
        }
        let outward = sums(out), homeward = sums(back)
        let at = clamp((s - ta) / step, 0, Double(steps)), i = min(steps - 1, Int(at)), f = at - Double(i)
        let shows = smooth(0.03, 0.12, litOf(sky.sun(mid), m0))
        // Does it get all the way? Only then, and only while it is with the moon, may the count change from `out` to
        // `back`: the two are then the same bearing.
        var arrives = shows >= 1 && outward.come[steps] >= 1
        if arrives {
            let first = outward.come.firstIndex { $0 > 1 } ?? 0
            let k = min(steps - 1, first - 1), a = quick(out[k]), d = quick(out[k + 1]) - a, rest = (1 - outward.come[k]) / step
            let g = clamp(abs(d) < 1e-12 ? rest / a : ((a * a + 2 * d * rest).squareRoot() - a) / d)
            arrives = go(homeward, k, g) >= 1
        }
        if arrives {
            swing = come(outward, i, f) >= 1
                ? min(1, go(homeward, i, f)) * mix(back[i], back[i + 1], f) : come(outward, i, f) * mix(out[i], out[i + 1], f)
        } else {
            swing = shows * min(1, come(outward, i, f), go(outward, i, f)) * mix(out[i], out[i + 1], f)
        }
    }
    return wrap(lineAt(s) + aside + swing, 360)
}

// Where a time zone is, near enough for dawn and dusk: latitude and longitude in whole degrees, old names included. A
// zone that is not listed gets the latitude of its region, and its longitude from its clock.
private let towns: [String: (Double, String)] = [
    "Europe": (50, "London 52 0,Dublin 53 -6,Lisbon 39 -9,Madrid 40 -4,Paris 49 2,Brussels 51 4,Amsterdam 52 5,Berlin 52 13,Zurich 47 9,Vienna 48 16,Rome 42 12,Prague 50 14,Budapest 48 19,Warsaw 52 21,Copenhagen 56 13,Oslo 60 11,Stockholm 59 18,Helsinki 60 25,Tallinn 59 25,Riga 57 24,Vilnius 55 25,Athens 38 24,Bucharest 44 26,Sofia 43 23,Belgrade 45 20,Kyiv 50 31,Kiev 50 31,Istanbul 41 29,Moscow 56 38"),
    "America": (38, "St_Johns 48 -53,Halifax 45 -64,New_York 41 -74,Toronto 44 -79,Chicago 42 -88,Winnipeg 50 -97,Denver 40 -105,Edmonton 54 -113,Phoenix 33 -112,Los_Angeles 34 -118,Vancouver 49 -123,Anchorage 61 -150,Mexico_City 19 -99,Havana 23 -82,Puerto_Rico 18 -66,Panama 9 -80,Bogota 5 -74,Caracas 10 -67,Guayaquil -2 -80,Lima -12 -77,La_Paz -16 -68,Santiago -33 -71,Argentina/Buenos_Aires -35 -58,Buenos_Aires -35 -58,Montevideo -35 -56,Sao_Paulo -24 -47,Manaus -3 -60"),
    "Asia": (32, "Jerusalem 32 35,Beirut 34 36,Riyadh 25 47,Baghdad 33 44,Tehran 36 51,Dubai 25 55,Karachi 25 67,Kolkata 23 88,Calcutta 23 88,Kathmandu 28 85,Katmandu 28 85,Colombo 7 80,Dhaka 24 90,Dacca 24 90,Yangon 17 96,Rangoon 17 96,Bangkok 14 101,Ho_Chi_Minh 11 107,Saigon 11 107,Jakarta -6 107,Singapore 1 104,Kuala_Lumpur 3 102,Manila 15 121,Hong_Kong 22 114,Taipei 25 122,Shanghai 31 121,Seoul 38 127,Tokyo 36 140,Almaty 43 77,Tashkent 41 69,Novosibirsk 55 83,Vladivostok 43 132"),
    "Africa": (5, "Casablanca 34 -8,Algiers 37 3,Tunis 37 10,Cairo 30 31,Lagos 6 3,Accra 6 0,Nairobi -1 37,Addis_Ababa 9 39,Johannesburg -26 28"),
    "Australia": (-32, "Perth -32 116,Adelaide -35 139,Darwin -12 131,Brisbane -27 153,Sydney -34 151,Melbourne -38 145,Hobart -43 147"),
    "Pacific": (-14, "Honolulu 21 -158,Auckland -37 175"), "Atlantic": (35, "Reykjavik 64 -22"), "Indian": (-12, ""),
]

/// A rough place for a time zone.
func placeOf(_ zone: TimeZone, year: Int) -> SkyWorld.Place {
    let parts = zone.identifier.split(separator: "/", maxSplits: 1).map(String.init)
    let (latitude, listed) = towns[parts.first ?? ""] ?? (40, "")
    if parts.count > 1 {
        for town in listed.split(separator: ",") {
            let words = town.split(separator: " ")
            if words[0] == parts[1] { return .init(lat: Double(words[1])!, lon: Double(words[2])!) }
        }
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let offsets = [1, 7].compactMap { calendar.date(from: DateComponents(year: year, month: $0, day: 1)) }.map(zone.secondsFromGMT)
    return .init(lat: latitude, lon: Double(offsets.min() ?? 0) / 240)
}

/// Open-Meteo's weather codes, as amounts from 0 to 1.
private func wet(_ code: Int) -> (rain: Double, snow: Double, fog: Double, storm: Double) {
    let rain: [Int: Double] = [51: 0.2, 53: 0.32, 55: 0.45, 61: 0.45, 63: 0.7, 65: 1, 80: 0.5, 81: 0.75, 82: 1, 66: 0.5, 67: 0.8]
    let snow: [Int: Double] = [71: 0.4, 73: 0.7, 75: 1, 77: 0.4, 85: 0.6, 86: 1]
    return (rain[code] ?? (code >= 95 ? 0.85 : 0), snow[code] ?? 0, code == 45 || code == 48 ? 1 : 0, code >= 95 ? 1 : 0)
}

/// The fair weather of a day without a report: one set of numbers for the day and the place.
private struct Fair {
    var cover, high, wind, from, veer, jet: Double
    init(_ day: Int, _ spot: UInt32) {
        var dice = Dice((bits(day) &* 2_654_435_761) ^ spot)
        cover = 0.1 + dice.roll() * 0.32
        high = 0.25 + dice.roll() * 0.55
        wind = 6 + dice.roll() * 16
        from = dice.roll() * 360
        veer = 10 + dice.roll() * 40
        jet = 0.6 + dice.roll() * 0.8
    }
}

/// Where in the width of the picture the low sun is held: left of the middle, where the face leaves a gap between its
/// clock and its card.
func gapOf(_ aspect: Double) -> Double { clamp(0.5 - 0.145 / aspect, 0.4, 0.44) }

extension Sky {
    /// The sky for a moment. `hold` is where in the width of the picture the low sun and the moon are held.
    init(_ world: SkyWorld, aspect: Double = 16.0 / 9, hold: Double? = nil, zone: TimeZone = .current) {
        let hold = hold ?? gapOf(aspect), seconds = world.now.timeIntervalSince1970
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let place = world.place ?? placeOf(zone, year: calendar.component(.year, from: world.now)), isSouth = place.lat < 0
        // In a picture the date still decides the phase of the moon, taken at noon so that it can be taken twice.
        let noon = calendar.date(bySettingHour: 12, minute: 0, second: 0, of: world.now) ?? world.now
        let n = (world.hour != nil ? noon.timeIntervalSince1970 : seconds) / 86_400 - 10957.5
        let phase = wrap(moonOf(n).lon - sunOf(n).lon, 360) / 360
        let sky = world.hour != nil ? Heavens(isSouth: isSouth, phase: phase) : Heavens(lat: clamp(place.lat, -89, 89), lon: place.lon)
        let s = world.hour.map { wrap($0, 24) * 3600 } ?? seconds
        let sun = sky.sun(s), moon = sky.moon(s)
        let aside = atan((0.5 - hold) * 2 * Camera.half * aspect * Camera.level) / radian
        let bearing = cameraBearing(sky, s, aside)
        func body(_ it: Seen) -> Body {
            Body(height: lifted(it.height), bearing: it.bearing, direction: Camera.towards((it.bearing - bearing) * radian, lifted(it.height) * radian))
        }

        // One number for the place, which picks the flights, and one for the day and the place, which is the fair
        // weather of a day without a report.
        let spot = (bits(jsRound(place.lat) + 90) &* 40503) ^ (bits(jsRound(place.lon) + 180) &* 9973)
        let local = seconds / 86_400 + Double(zone.secondsFromGMT(for: world.now)) / 86_400, day = Int(local.rounded(.down))
        let into = (local - Double(day)) * 24
        var fair = Fair(world.hour != nil ? 2017 : day, spot)
        if world.hour == nil, into < 1 {
            // A new day does not change the sky at a stroke: yesterday's weather becomes today's over the first hour.
            let was = Fair(day - 1, spot), t = smooth(0, 1, into)
            fair.cover = mix(was.cover, fair.cover, t)
            fair.high = mix(was.high, fair.high, t)
            fair.wind = mix(was.wind, fair.wind, t)
            fair.from = was.from + half(fair.from - was.from) * t
            fair.veer = mix(was.veer, fair.veer, t)
            fair.jet = mix(was.jet, fair.jet, t)
        }

        let report = world.weather, code = report?.code ?? -1
        let total: Double = if let report {
            if let cloud = report.cloud, code <= 3 { clamp(cloud / 100) } else { [0: 0.03, 1: 0.2, 2: 0.5][code] ?? 1 }
        } else { fair.cover }
        let falls = report == nil ? (rain: 0, snow: 0, fog: 0, storm: 0) : wet(code)
        let closed = report == nil ? 0 : max(smooth(0.72, 0.97, total), code >= 45 ? 1 : 0)
        let speed = report?.windSpeed ?? fair.wind, from = report?.windFrom ?? fair.from
        // Wind is named for where it comes from, and goes the other way.
        func blow(_ angle: Double) -> Vector2 { Vector2(-sine(angle), -cosine(angle)) }
        // The air up where aircraft fly goes by the day and not by the report: a report that turned it would swing every
        // trail in the sky at once.
        let drift = 0.0016 + min(60, speed) * 0.00013, stream = 0.0011 * fair.jet

        self.init(
            sun: body(sun), isRising: sun.past < 0, moon: body(moon), phase: phase, lit: litOf(sun, moon), bearing: bearing,
            turn: Vector2(cosine(bearing), sine(bearing)),
            bearingIn: world.hour != nil ? { _ in bearing } : { cameraBearing(sky, s + $0, aside) },
            stars: Vector2(
                world.hour.map { wrap(n * 360.98564736629 + $0 * 15, 360) } ?? wrap(280.46061837 + 360.98564736629 * n + place.lon, 360),
                sky.lat
            ),
            spot: spot, key: "\(world.hour.map { "h\($0)" } ?? "r")|\(place.lat)|\(place.lon)|\((hold * 1000).rounded())",
            cover: closed > 0.5 ? 1 : total, closed: closed,
            high: fair.high * (1 - closed) * (report != nil && code == 0 && total < 0.1 ? 0.45 : 1),
            rain: falls.rain, snow: falls.snow, fog: falls.fog, storm: falls.storm, wind: blow(from) * drift,
            stream: blow(fair.from + fair.veer) * stream, damp: clamp(0.35 + fair.cover * 0.5 + fair.high * 0.3)
        )
    }
}

/// Halves go up, also below nought.
private func jsRound(_ value: Double) -> Int { Int((value + 0.5).rounded(.down)) }
