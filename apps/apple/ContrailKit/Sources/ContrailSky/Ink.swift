import Foundation

/// What the words in front of the sky wear, so that they can be read on the piece of sky behind them and never look like a
/// sticker on it. These are the rules of `face.js` of the receiver for Linux.
public struct Ink: Equatable, Sendable {
    /// A soft shade of the sky's own making behind some words, only as strong as the sky there asks for.
    public struct Shade: Equatable, Sendable {
        public var colour = SIMD3<Double>(), amount = 0.0
        public init(colour: SIMD3<Double> = SIMD3(), amount: Double = 0) {
            self.colour = colour
            self.amount = amount
        }
    }

    /// Light ink for the time and light words on smoked glass for the card: from dusk on, and under a sky as dark as that.
    public var isLight = false
    /// The same for the name, which stands where the sky is deeper.
    public var isNameLight = true
    public var shade = Shade(), nameShade = Shade()
    /// How strong the halo around the letters of the name is.
    public var nameHalo = 0.5
    /// What the QR code stands on: paper by day, and the same paper by moonlight. Never the brightest thing in a dark room.
    public var paper = SIMD3<Double>(1, 1, 1)
    public init() {}
}

/// Chooses the ink for one screen, and changes it only for a reason: a cloud that drifts by must not flip it.
public struct Inks: Sendable {
    public private(set) var ink: Ink?
    /// A day so dark that it wears the night's ink, and since when it has asked for the other one.
    private var isStorm = false, dims: Double?
    /// Since when the corner with the name has asked for the other ink.
    private var turns: Double?

    /// The sun's height, in degrees, under which the time and the card wear light ink: the middle of civil twilight.
    private static let dusk = -2.5
    /// How long a sky has to ask for the other ink before it gets it, in seconds.
    private static let hold = 55.0
    private static let night = SIMD3<Double>(4, 10, 22) / 255, white = SIMD3<Double>(1, 1, 1), moonlit = SIMD3<Double>(198, 207, 221) / 255

    public init() {}

    /// - Parameters:
    ///   - moves: whether the sky changes by itself. In a picture that stands still nothing drifts by.
    ///   - now: seconds of any clock.
    @discardableResult
    public mutating func see(_ look: SkyLook, moves: Bool, now: Double) -> Ink {
        /// In steps: a sky that changes a little all the time must not have the face drawn again each time.
        func step(_ v: Double, _ size: Double) -> Double { (v / size).rounded() * size }
        func step(_ c: SIMD3<Double>, _ size: Double) -> SIMD3<Double> { SIMD3(step(c.x, size), step(c.y, size), step(c.z, size)) }

        var next = Ink()
        next.isLight = isLight(look, moves, now)
        let help = Self.help(look, isLight: next.isLight)
        next.shade = Ink.Shade(colour: step(help.colour, 6 / 255), amount: step(help.amount, 0.04))

        // The top of a sky is deeper than its foot, and a cloud drifts in now and then: the name goes by its own corner.
        next.isNameLight = isNameLight(look, moves, now)
        let top = look.name, by = next.isNameLight ? clamp(1 - 0.44 / max(top.max, 0.01), 0, 0.7) : clamp((0.56 - top.min) * 1.6, 0, 0.55)
        next.nameShade = Ink.Shade(colour: step(mix(look.top, next.isNameLight ? Self.night : Self.white, 0.45), 6 / 255), amount: step(by, 0.05))
        next.nameHalo = step(clamp((next.isNameLight ? 0.36 : 0.5) + (top.max - top.min) * 0.5, 0, 0.8), 0.05)
        next.paper = step(mix(Self.moonlit, Self.white, smooth(0.2, 0.7, look.light)), 3 / 255)
        ink = next
        return next
    }

    /// It turns at a fixed height of the sun, which passes any height twice a day, where a brightness can hover around a threshold all evening.
    private mutating func isLight(_ look: SkyLook, _ moves: Bool, _ now: Double) -> Bool {
        let before = ink?.isLight
        if look.sunHeight < Self.dusk + (before.map { $0 ? 0.3 : -0.3 } ?? 0) {
            (isStorm, dims) = (false, nil)
            return true
        }
        // A day can be dark as well: under a storm, or above the clouds, where a gap shows the sea. The time then wears the ink
        // that needs less help. Under a dark sky light words look right even where the sun breaks through behind them.
        let gain = Self.help(look, isLight: false).amount - Self.help(look, isLight: true).amount + clamp(1.5 * (0.56 - look.light), 0, 0.3)
        let wants = gain > (isStorm ? -0.12 : 0.12)
        if wants == isStorm {
            dims = nil
        } else {
            let since = dims ?? now
            dims = since
            if before == nil || !moves || now - since > (abs(gain) > 0.3 ? Self.hold / 5 : Self.hold) { (isStorm, dims) = (wants, nil) }
        }
        return isStorm
    }

    /// In a sky of a middle tone, streaks of thin cloud on blue, light letters on a deeper shade are the ones that are read.
    private mutating func isNameLight(_ look: SkyLook, _ moves: Bool, _ now: Double) -> Bool {
        let before = ink?.isNameLight, top = look.name.mean, wants = top < 0.6 + (before.map { $0 ? 0.02 : -0.02 } ?? 0)
        if let before, wants != before, moves, abs(top - 0.6) <= 0.12 {
            let since = turns ?? now
            turns = since
            if now - since <= Self.hold { return before }
        }
        turns = nil
        return wants
    }

    /// What the sky behind the time needs for an ink to stand on it: the shade that is laid there, and by how much. Where it is
    /// uneven it is calmed by as much as it is uneven, and where it is neither dark nor bright it is helped by as much as the
    /// ink needs. The tiny copy that this is read from has smoothed the worst away, so its ends are taken a quarter further out.
    private static func help(_ look: SkyLook, isLight: Bool) -> Ink.Shade {
        let foot = look.left, uneven = foot.max - foot.min
        // Light ink stands at 6 to 1 on anything under 0.37. The shade is a deeper tone of the sky it lies on: near black, it looks like soot on a sunset.
        if isLight { return Ink.Shade(colour: mix(look.ground, night, 0.7), amount: clamp(max((uneven - 0.1) * 1.2, 1 - 0.37 / max(foot.max + uneven / 4, 0.01)), 0, 0.6)) }
        // Dark ink wants the sky over 0.56. The mist is of the sky's own colour, which does not turn milky.
        let shade = mix(look.ground, white, 0.72), worst = max(0, foot.min - uneven / 4)
        return Ink.Shade(colour: shade, amount: clamp(max((uneven - 0.1) * 1.2, (0.56 - worst) / max(luma(shade) - worst, 0.01)), 0, 0.7))
    }
}
