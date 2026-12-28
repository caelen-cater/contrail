import Foundation

/// How dark and how bright the sky is behind the words that stand on it, and what colours it has: enough to pick an ink.
public struct SkyLook: Equatable, Sendable {
    /// The darkest, the brightest and the middle luminance of a part of the picture.
    public struct Place: Equatable, Sendable {
        public var min, max, mean: Double
        public init(min: Double, max: Double, mean: Double) {
            self.min = min
            self.max = max
            self.mean = mean
        }
    }
    /// How bright the lower third of the picture is, and its colour as red, green and blue from 0 to 1.
    public var light: Double, ground: SIMD3<Double>
    /// The colour at the top of the picture.
    public var top: SIMD3<Double>
    /// Degrees above the horizon.
    public var sunHeight: Double
    /// Behind the name at the top left, behind the time low on the left, and behind the card low on the right.
    public var name, left, right: Place
}

/// Where a face has words, as shares of the picture: left, right, top, bottom.
private let words: [(Double, Double, Double, Double)] = [(0.03, 0.2, 0.02, 0.12), (0, 0.36, 0.77, 0.95), (0.66, 1, 0.5, 0.95)]

/// How far the wind has carried each kind of cloud, in the measure of the noise it is made of. While the sky runs the
/// clouds move on from where they were, so a change of wind turns them and does not throw them across the sky.
struct Drift {
    private static let round = (low: 32.0, high: 5120.0, closed: 2560.0, veil: 256.0)
    private var at: Double?
    private(set) var low = Vector2(), high = Vector2(), closed = Vector2(), veil = Vector2()

    mutating func move(to t: Double, _ sky: Sky, grain: Double) {
        let far = sky.stream * 0.5, across = Camera.toCamera(sky.wind, sky.turn), step = at.map { t - $0 } ?? .infinity, anew = step < 0 || step > 120
        func moved(_ was: Vector2, _ pace: Vector2, _ by: Double) -> Vector2 {
            let now = anew ? pace * t : was + pace * step
            return Vector2(wrap(now.x, by), wrap(now.y, by))
        }
        low = moved(low, sky.wind * -grain, Self.round.low)
        // Thin cloud is combed along one direction: its noise is turned and stretched, and so is its drift.
        high = moved(high, Vector2(-(0.92 * far.x + 0.39 * far.y) * 0.34, -(-0.39 * far.x + 0.92 * far.y) * 1.25), Self.round.high)
        closed = moved(closed, sky.wind * -0.42, Self.round.closed)
        veil = moved(veil, across * -0.6, Self.round.veil)
        at = t
    }
}

/// One sky, ready to be painted: what it was worked out from, and every number the shader needs.
struct Moment {
    var t: Double, sky: Sky, colours: Colours, shine: Double, numbers: [String: [SIMD4<Float>]]
    var falls: Falling.Kind?

    // The clocks that the shaders are given start again from nought, each on a period after which every noise that reads
    // it is back where it was.
    static let trailClock = 102_400.0
    private static let twinkle = 2550 * Double.pi, shape = 2560.0
    private static let moonSize = 0.027, sunSize = 0.0125
    /// The colour of the sun's disc by its height in degrees.
    private static let disc: [(Double, Vector3)] = [
        (-1, [1, 0.3, 0.14]), (0.2, [1, 0.4, 0.17]), (1.2, [1, 0.6, 0.24]), (2.4, [1, 0.82, 0.44]), (3.6, [1, 0.95, 0.72]), (8, [1, 0.98, 0.88]),
        (16, [1, 1, 0.96]),
    ]

    /// - Parameter t: the sky's clock.
    init(_ sky: Sky, at t: Double, aspect: Double, drift: inout Drift, shapes: Shapes) {
        let c = Colours(sky), sun = sky.sun, moon = sky.moon, turn = sky.turn
        let flatSun = { $0 == 0 ? 1 : $0 }(length(Vector2(sun.direction.x, sun.direction.z)))
        // The moon's face is turned so that its lit side looks at the sun.
        let lean = sun.direction - moon.direction * dot(sun.direction, moon.direction)
        let moonX = lean / { $0 == 0 ? 1 : $0 }(length(lean)) * (sky.phase < 0.5 ? 1 : -1)
        let moonY = Vector3(
            moon.direction.y * moonX.z - moon.direction.z * moonX.y, moon.direction.z * moonX.x - moon.direction.x * moonX.z,
            moon.direction.x * moonX.y - moon.direction.y * moonX.x
        )
        // By day the moon shows only once it has climbed out of the haze, and never beside the sun.
        let moonUp = smooth(-2.5, 0.5, moon.height) * (sky.lit > 0.015 ? 1 : 0) * (1 - smooth(-4, 0, sun.height) * (1 - smooth(9, 17, moon.height)))
        // The clouds are lit by the sun until it is well down, then by the moon if there is one.
        let lamp = sun.height > -7 ? sun.direction : moon.height > 0 ? moon.direction : Vector3(0, 1, 0)
        // Under a sky that has closed there are no heaps to be seen.
        let cover = sky.cover * (1 - smooth(0.4, 0.9, sky.closed)), grain = 1.95 - 0.5 * cover
        drift.move(to: t, sky, grain: grain)
        // A storm is a slow swell of light far off in the cloud ahead, now and then: never a flash, and not at every beat.
        let beat = (t / 17).rounded(.down)
        func roll(_ n: Double) -> Double {
            let v = sin((beat + 31) * (12.9898 + n * 78.233)) * 43758.5453
            return v - v.rounded(.down)
        }
        let swell = roll(5) < 0.55 ? clamp((t - beat * 17 - roll(1) * 11) / 3.4) : 0
        let shine = smooth(-1.2, 2.5, sun.height) * (1 - c.closed * 0.92)
        // White when it is high, then yellow, orange and red on its way down, a little larger and squeezed flat by the air.
        let above = Self.disc.firstIndex { $0.0 >= sun.height } ?? Self.disc.count - 1, lower = Self.disc[max(0, above - 1)], upper = Self.disc[above]
        let between = upper.0 == lower.0 ? 0 : clamp((sun.height - lower.0) / (upper.0 - lower.0))
        let squeezed = 0.84 + 0.16 * smooth(0, 6, sun.height)
        // The sky of the stars, as three directions of the camera's: it is tilted by the latitude and turns with the hour.
        let turned = sky.stars.x * radian, tilted = sky.stars.y * radian
        let east = Vector3(turn.x, 0, turn.y), south = Vector3(sin(tilted) * turn.y, cos(tilted), -sin(tilted) * turn.x)

        func one(_ x: Double, _ y: Double = 0, _ z: Double = 0, _ w: Double = 0) -> [SIMD4<Float>] {
            [SIMD4(Float(x), Float(y), Float(z), Float(w))]
        }
        func one(_ v: Vector3, _ w: Double = 0) -> [SIMD4<Float>] { one(v.x, v.y, v.z, w) }
        func one(_ a: Vector2, _ b: Vector2 = Vector2()) -> [SIMD4<Float>] { one(a.x, a.y, b.x, b.y) }

        var n: [String: [SIMD4<Float>]] = [:]
        n["uTan"] = one(Camera.half * aspect, Camera.half)
        n["uCam"] = one(Camera.up, Camera.level)
        n["uTurn"] = one(turn)
        n["uSky"] = c.sky.flatMap { one($0) }
        n["uGround"] = one(c.ground)
        n["uGlow"] = one(c.glow)
        n["uGlowLook"] = one(c.glowAmount, c.glowHeight, smooth(12, 5, sun.height) * smooth(-4, -1, sun.height) * (1 - c.closed))
        n["uSunCol"] = one(c.sun)
        n["uSun"] = one(sun.direction, shine)
        n["uSunFlat"] = one(sun.direction.x / flatSun, sun.direction.z / flatSun)
        n["uSunDisc"] = one(mix(lower.1, upper.1, between))
        n["uSunLook"] = one(
            Self.sunSize * (1.4 - 0.4 * smooth(0, 8, sun.height)), 1 / (squeezed * squeezed) - 1, 0.3 + 0.7 * smooth(0, 10, sun.height),
            smooth(-1.6, -0.4, sun.height) * (1 - c.closed * 0.96)
        )
        n["uMoon"] = one(moon.direction, sky.phase)
        n["uMoonX"] = one(moonX)
        n["uMoonY"] = one(moonY)
        n["uMoonLook"] = one(Self.moonSize, moonUp * (1 - c.closed * 0.96) * (1 - 0.45 * c.daylight), 1, smooth(-7, -1, sun.height))
        n["uLight"] = one(lamp, 1)
        n["uLightLay"] = one(Camera.toWorld(Vector2(lamp.x, lamp.z), turn))
        n["uLowLit"] = one(c.lowLit)
        n["uLowShade"] = one(c.lowShade)
        n["uHighLit"] = one(c.highLit)
        n["uHighShade"] = one(c.highShade)
        n["uCloud"] = one(cover, sky.closed, sky.high)
        n["uHeap"] = one(grain, shapes.strength(for: 0.02 + 0.42 * pow(cover, 1.3)), 0.38 + 0.24 * cover, 13)
        n["uWet"] = one(sky.rain, sky.snow, sky.fog, sky.storm)
        n["uDrift"] = one(drift.low, drift.high)
        n["uDrift2"] = one(drift.closed, drift.veil)
        n["uTime"] = one(
            t.truncatingRemainder(dividingBy: Self.twinkle), (t * 0.004).truncatingRemainder(dividingBy: Self.shape),
            t.truncatingRemainder(dividingBy: Self.trailClock), 3
        )
        n["uNight"] = one(c.stars * (1 - c.closed) * (1 - 0.35 * c.moonlight), c.moonlight, c.daylight, c.dark)
        let struck = Camera.toWorld(Vector2((roll(2) - 0.5) * 12, 3.5 + roll(3) * 7), turn)
        n["uFlash"] = one(struck.x, struck.y, sky.storm * pow(sin(.pi * swell), 2) * 0.3 * (0.5 + 0.5 * roll(4)))
        n["uStarX"] = one(south * cos(turned) - east * sin(turned))
        n["uStarY"] = one(south * sin(turned) + east * cos(turned))
        n["uStarZ"] = one(-cos(tilted) * turn.y, sin(tilted), cos(tilted) * turn.x)

        self.t = t
        self.sky = sky
        colours = c
        self.shine = shine
        numbers = n
        falls = sky.snow > 0.02 ? .snow : sky.rain > 0.4 ? .rain : sky.rain > 0.02 ? .drizzle : nil
    }

    /// The numbers of a shader in the order in which it wants them.
    static func packed(_ order: [(String, Int)], _ numbers: [String: [SIMD4<Float>]]) -> [SIMD4<Float>] {
        order.flatMap { name, count -> [SIMD4<Float>] in
            let given = numbers[name] ?? []
            assert(given.count == count, "\(name) wants \(count)")
            return given + Array(repeating: .zero, count: count - given.count)
        }
    }

    func packed(width: Int, height: Int) -> [SIMD4<Float>] {
        var all = numbers
        all["uRes"] = [SIMD4(Float(width), Float(height), 0, 0)]
        all["uUnit"] = [SIMD4(Float(height) / 720, 0, 0, 0)]
        return Self.packed(ShaderNumbers.sky, all)
    }

    /// The trails and aircraft over this sky, for a display of so many pixels.
    func flights(_ traffic: Traffic, at now: Double, turn: Vector2, width: Double, height: Double, seen: Double = 1, blinks: Bool) -> Ribbons {
        Ribbons(traffic.at(now, sky, from: t, aspect: width / height), width: width, height: height, turn: turn, light: FlightLight(
            lit: colours.highLit, sun: colours.sun * shine, dark: colours.sky[3] * 0.6, sunDirection: sky.sun.direction, seen: seen, t: now, blinks: blinks
        ))
    }

    /// What a tiny copy of the finished sky says about the picture. Its first row is the foot.
    func look(_ tiny: [UInt8], width: Int, height: Int) -> SkyLook {
        var sum = Vector3(), count = 0.0
        var places = words.map { _ in (min: 1.0, max: 0.0, sum: 0.0, count: 0.0) }
        for row in 0..<height {
            for column in 0..<width {
                let i = (row * width + column) * 4, colour = Vector3(Double(tiny[i]), Double(tiny[i + 1]), Double(tiny[i + 2])) / 255
                let x = (Double(column) + 0.5) / Double(width), y = 1 - (Double(row) + 0.5) / Double(height)
                if y > 2.0 / 3 {
                    sum += colour
                    count += 1
                }
                for (at, place) in words.enumerated() where x >= place.0 && x <= place.1 && y >= place.2 && y <= place.3 {
                    let l = luma(colour)
                    places[at] = (min(places[at].min, l), max(places[at].max, l), places[at].sum + l, places[at].count + 1)
                }
            }
        }
        let ground = sum / max(1, count), found = places.map { SkyLook.Place(min: $0.min, max: $0.max, mean: $0.sum / max(1, $0.count)) }
        return SkyLook(
            light: luma(ground), ground: ground, top: colours.sky[4], sunHeight: sky.sun.height, name: found[0], left: found[1], right: found[2]
        )
    }

    /// What the picture is like where nothing has been painted yet: worked out from the colours of the hour.
    var guess: SkyLook {
        let c = colours, low = c.sky.prefix(3).map(luma), cloud = sky.cover > 0.05 && c.closed < 0.5 ? luma(c.lowLit) : 0
        let near = smooth(22, 8, abs(sky.sun.height - 6)) * smooth(-1.2, 2.5, sky.sun.height) * (1 - c.closed)
        let least = min(low.min()!, c.light) * 0.92, most = min(1, max(low.max()!, cloud, luma(c.glow) * c.glowAmount) + 0.35 * near)
        let foot = SkyLook.Place(min: least, max: most, mean: (least + most) / 2), top = luma(c.sky[4]), high = min(1, top + (cloud > 0 ? 0.3 * (cloud - top) : 0))
        return SkyLook(
            light: c.light, ground: c.foot, top: c.sky[4], sunHeight: sky.sun.height, name: .init(min: top, max: high, mean: (top + high) / 2), left: foot, right: foot
        )
    }
}
