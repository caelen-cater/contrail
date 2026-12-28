import Foundation

/// Every colour the painters need for a sky, as red, green and blue from 0 to 1.
struct Colours {
    /// The clear air from the horizon to the top of the picture.
    var sky: [Vector3]
    var ground, glow: Vector3
    var glowAmount, glowHeight: Double
    var lowLit, lowShade, highLit, highShade, sun: Vector3
    var stars, moonlight, daylight, dark, closed: Double
    /// What the lower third of the picture comes to, for whoever puts words in front of it.
    var foot: Vector3
    var light: Double
}

// By the height of the sun. Each entry is a picture that was chosen by eye: five colours from the horizon to the top, the
// ground, the glow the sun leaves on the horizon with how much and how tall, then light and shade on low cloud and on
// what is far up, the colour of the sun itself, and how many stars. Between them everything is mixed in OKLab, which
// takes blue to orange without passing through grey.
private struct Key {
    var at: Double, sky: [Vector3], ground, glow: Vector3, glowAmount, glowHeight: Double
    var lowLit, lowShade, highLit, highShade, sun: Vector3, stars: Double

    init(_ at: Double, _ sky: [UInt32], _ ground: UInt32, _ glow: UInt32, _ glowAmount: Double, _ glowHeight: Double,
         _ lowLit: UInt32, _ lowShade: UInt32, _ highLit: UInt32, _ highShade: UInt32, _ sun: UInt32, _ stars: Double) {
        self.at = at
        self.sky = sky.map(lab)
        self.ground = lab(ground)
        self.glow = lab(glow)
        self.glowAmount = glowAmount
        self.glowHeight = glowHeight
        self.lowLit = lab(lowLit)
        self.lowShade = lab(lowShade)
        self.highLit = lab(highLit)
        self.highShade = lab(highShade)
        self.sun = lab(sun)
        self.stars = stars
    }

    func mixed(_ b: Key, _ t: Double) -> Key {
        var out = self
        out.sky = zip(sky, b.sky).map { mix($0, $1, t) }
        out.ground = mix(ground, b.ground, t)
        out.glow = mix(glow, b.glow, t)
        out.glowAmount = mix(glowAmount, b.glowAmount, t)
        out.glowHeight = mix(glowHeight, b.glowHeight, t)
        out.lowLit = mix(lowLit, b.lowLit, t)
        out.lowShade = mix(lowShade, b.lowShade, t)
        out.highLit = mix(highLit, b.highLit, t)
        out.highShade = mix(highShade, b.highShade, t)
        out.sun = mix(sun, b.sun, t)
        out.stars = mix(stars, b.stars, t)
        return out
    }
}

private let day: [Key] = [
    Key(-18, [0x18264a, 0x101c3c, 0x0a132c, 0x060b1e, 0x030612], 0x060a16, 0x3a2c40, 0.0, 0.05, 0x141c36, 0x0a1024, 0x1a2240, 0x0e1530, 0x000000, 1),
    Key(-12, [0x3f4266, 0x20356a, 0x122858, 0x0a1a3e, 0x060e26], 0x0b1022, 0xa8503c, 0.62, 0.05, 0x161f44, 0x0d1532, 0x2a3158, 0x161f44, 0x000000, 0.75),
    Key(-8, [0x7c5868, 0x465c94, 0x234a8a, 0x122c66, 0x0a1844], 0x141428, 0xd05a38, 0.75, 0.06, 0x343760, 0x222c56, 0xa8586a, 0x252f5c, 0x000000, 0.3),
    Key(-5, [0xc8744e, 0x8e8eae, 0x3f6aaa, 0x1d4288, 0x102862], 0x201a2e, 0xf7703a, 0.9, 0.085, 0xc8706c, 0x38446e, 0xf4866c, 0x3c467a, 0xff5a30, 0.06),
    Key(-2.5, [0xe88448, 0xb8948c, 0x5c7cae, 0x2a5096, 0x193876], 0x2c2030, 0xff8440, 0.95, 0.1, 0xee8468, 0x454a78, 0xffa070, 0x5c608e, 0xff6c36, 0),
    Key(0, [0xee8c44, 0xcc9e80, 0x6c8cb8, 0x365fa2, 0x204484], 0x3e2c36, 0xff9440, 1.0, 0.12, 0xff9c5a, 0x544f7c, 0xffc890, 0x847e9e, 0xff9044, 0),
    Key(3, [0xf0a252, 0xd8b48e, 0x7e9ec6, 0x4272b0, 0x285496], 0x5c464c, 0xffae54, 0.82, 0.14, 0xffd29c, 0x6c6a8e, 0xffe8c0, 0xaaa6c0, 0xffc474, 0),
    Key(8, [0xf0d6a8, 0xc6d2da, 0x82b2dc, 0x4489cc, 0x2264b2], 0x8a8a90, 0xffdc9c, 0.5, 0.17, 0xfbe8c8, 0x7e86aa, 0xfff6e4, 0xd0d4e2, 0xffe2b0, 0),
    Key(16, [0xe6e6dc, 0xb0cfe8, 0x6eaee4, 0x3888d8, 0x1b62bc], 0xa0b0c0, 0xfff0d0, 0.26, 0.2, 0xfff7e6, 0x8a9abc, 0xfffbf2, 0xdce4f0, 0xffeec6, 0),
    Key(35, [0xc8dff3, 0x9ac5ee, 0x5a9ee4, 0x2a78d2, 0x1356b6], 0x9cb4cc, 0xffffff, 0.1, 0.2, 0xffffff, 0x8ea4c6, 0xffffff, 0xe0e9f5, 0xfffaf0, 0),
]

// Under a closed sky, for each kind of one, by day and by night: the same five heights, then the light on the sheet and
// its dark. By day the light is what comes through where the sheet is thin. By night it is what a town throws up at it.
private struct Grey {
    var day, night: [Vector3]
    init(_ day: [UInt32], _ night: [UInt32]) {
        self.day = day.map(lab)
        self.night = night.map(lab)
    }
    func at(_ i: Int, _ daylight: Double) -> Vector3 { mix(night[i], day[i], daylight) }
}

private let overcast = Grey([0xc4c8cc, 0xadb3ba, 0x979ea7, 0x89919b, 0x808893, 0xdfe2e5, 0x4b535f], [0x4a4246, 0x37353f, 0x282a38, 0x1f2233, 0x191d2e, 0x6b5a52, 0x12151f])
private let drizzle = Grey([0xc6cace, 0xb9bec4, 0xa9b0b8, 0x9ea6af, 0x98a0aa, 0xd9dde0, 0x858e99], [0x4c4548, 0x3d3a42, 0x2f3039, 0x272a36, 0x222633, 0x5f524e, 0x1a1d28])
private let rain = Grey([0x7f868d, 0x737a82, 0x69717a, 0x616973, 0x5b636d, 0x959ca4, 0x454d58], [0x4a4144, 0x3b373c, 0x2b2a31, 0x1f2029, 0x191b25, 0x5f514b, 0x0e1018])
private let storm = Grey([0x757c82, 0x616971, 0x4e5761, 0x404853, 0x38404b, 0xc4c8c0, 0x262d37], [0x2f2d34, 0x24242c, 0x1a1c25, 0x14161f, 0x10121b, 0x5e5653, 0x08090f])
private let snow = Grey([0xd9d8d7, 0xc9cacd, 0xb9bcc1, 0xadb1b7, 0xa6aab1, 0xebeae9, 0x93989f], [0x625352, 0x544a4d, 0x464048, 0x3d3a45, 0x373541, 0x7a6862, 0x2a2934])
private let fog = Grey([0xbcc1c4, 0xbdc2c5, 0xbfc4c7, 0xc2c6c9, 0xc4c8cb, 0xd8dbdc, 0x9ea4a9], [0x5a504d, 0x564d4b, 0x514948, 0x4c4546, 0x474143, 0x5e534e, 0x2c2a2e])

private let moonlit = lab(0x8fa6d8)

private func lab(_ hex: UInt32) -> Vector3 {
    func linear(_ shift: UInt32) -> Double {
        let v = Double(hex >> shift & 255) / 255
        return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
    }
    let r = linear(16), g = linear(8), b = linear(0)
    let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return Vector3(
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    )
}

/// Back to what the display is sent.
private func shown(_ c: Vector3) -> Vector3 {
    let l = pow(c.x + 0.3963377774 * c.y + 0.2158037573 * c.z, 3), m = pow(c.x - 0.1055613458 * c.y - 0.0638541728 * c.z, 3)
    let s = pow(c.x - 0.0894841775 * c.y - 1.291485548 * c.z, 3)
    func coded(_ v: Double) -> Double {
        let c = clamp(v)
        return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055
    }
    return Vector3(
        coded(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), coded(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        coded(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    )
}

private func scaled(_ c: Vector3, _ k: Double) -> Vector3 { Vector3(c.x * k, c.y, c.z) }

private func key(at height: Double) -> Key {
    guard let next = day.firstIndex(where: { $0.at >= height }) else { return day[day.count - 1] }
    if next == 0 { return day[0] }
    let a = day[next - 1], b = day[next]
    return a.mixed(b, (height - a.at) / (b.at - a.at))
}

extension Colours {
    init(_ sky: Sky) {
        var key = key(at: sky.sun.height)
        // The two ends of the day are not the same picture: a morning is clearer and rosier, an evening warmer.
        let low = 1 - smooth(5, 16, abs(sky.sun.height)), turn = sky.isRising ? Vector3(0, 0.014, -0.03) : Vector3(0, 0.004, 0.012)
        func tint(_ c: Vector3, _ k: Double = 1) -> Vector3 { c + turn * low * k }
        key.glow = tint(key.glow)
        key.lowLit = tint(key.lowLit)
        key.highLit = tint(key.highLit)
        key.sun = tint(key.sun)
        key.sky = zip(key.sky, [1, 0.7, 0.25, 0, 0]).map { tint($0, $1) }
        let daylight = smooth(-9, 6, sky.sun.height), dark = 1 - smooth(-16, -6, sky.sun.height)
        // The moon lifts a clear night from navy to a blue that has light in it.
        let moonlight = dark * smooth(-2, 8, sky.moon.height) * sky.lit
        let closed = max(sky.closed, sky.fog * 0.9)
        // Which closed sky it is (the shader reads the same amounts): thin and flat in drizzle, heavy in rain, and each
        // kind takes over from the ones before it.
        let kinds: [(Grey, Double)] = [
            (drizzle, smooth(0.1, 0.3, sky.rain) * (1 - smooth(0.4, 0.62, sky.rain))), (rain, smooth(0.4, 0.62, sky.rain)),
            (storm, sky.storm), (snow, smooth(0, 0.35, sky.snow)), (fog, sky.fog),
        ]
        let grey = (0..<7).map { i -> Vector3 in
            let c = kinds.reduce(overcast.at(i, daylight)) { mix($0, $1.0.at(i, daylight), $1.1) }
            // The heaviest rain is darker again, and a moon behind the sheet lifts all of it a little.
            return mix(scaled(c, 1 - 0.1 * smooth(0.7, 1, sky.rain) * (1 - sky.storm)), moonlit, moonlight * 0.07)
        }
        // A little of the hour still shows through a closed sky by day: warm at its ends.
        let warmth = [0.22, 0.18, 0.1, 0.06, 0.05]
        let stops = key.sky.enumerated().map { i, clear -> Vector3 in
            var lit = mix(clear, moonlit, moonlight * 0.06)
            lit.x += moonlight * 0.02
            let tinted = mix(grey[i], Vector3(grey[i].x, clear.y, clear.z), warmth[i] * (1 - dark))
            return mix(lit, tinted, closed)
        }
        let overLit = mix(grey[5], Vector3(grey[5].x, key.lowLit.y, key.lowLit.z), 0.15 * (1 - dark))
        // Under a closed sky the land is dark against the bright foot of the sheet, and fog is the colour of that foot.
        let land = mix(scaled(grey[4], 0.7), mix(stops[0], overLit, 0.5), sky.fog * 0.9)

        self.sky = stops.map(shown)
        ground = shown(mix(key.ground, land, closed))
        glow = shown(key.glow)
        glowAmount = key.glowAmount * (1 - closed * 0.86)
        glowHeight = key.glowHeight
        lowLit = shown(mix(mix(key.lowLit, moonlit, moonlight * 0.5), overLit, closed))
        lowShade = shown(mix(mix(key.lowShade, moonlit, moonlight * 0.08), grey[6], closed))
        highLit = shown(mix(key.highLit, moonlit, moonlight * 0.35))
        highShade = shown(key.highShade)
        sun = shown(key.sun)
        stars = key.stars
        self.moonlight = moonlight
        self.daylight = daylight
        self.dark = dark
        self.closed = closed
        let base = (self.sky[0] * 0.3 + self.sky[1] * 0.45 + self.sky[2] * 0.25) * (1 - 0.2 * glowAmount) + glow * (0.2 * glowAmount)
        foot = mix(base, mix(lowShade, lowLit, 0.6), clamp(sky.cover * 0.5 * (1 - closed)) * 0.35)
        light = luma(foot)
    }
}
