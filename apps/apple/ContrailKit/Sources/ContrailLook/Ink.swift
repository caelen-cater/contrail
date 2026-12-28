import ContrailSky
import SwiftUI

/// What the face of the home screen wears, from what the sky behind it looks like: dark ink on a bright sky and light ink
/// on a deep one, paper by day and smoked glass from dusk, and as much shade behind the words as the sky there asks for.
@MainActor @Observable
public final class FaceInk {
    public struct Shade: Equatable {
        var colour = SIMD3<Double>(), amount = 0.0
    }

    /// Light ink for the time and the card, and smoked glass under its words.
    private(set) var isDark = false
    private(set) var shade = Shade()
    /// Light ink for the name, which goes by its own corner of the sky: that is much deeper than the foot at noon.
    public private(set) var isNameLight = true
    public private(set) var nameShade = Shade()
    public private(set) var nameHalo = 0.5
    /// Paper by day, and the same paper by moonlight: never the brightest thing in a dark room.
    private(set) var paper = SIMD3<Double>(1, 1, 1)
    private(set) var isSunUp = true

    @ObservationIgnored private var isStorm = false
    @ObservationIgnored private var hasSeen = false
    /// Since when the sky behind the name has asked for the other ink.
    @ObservationIgnored private var turns: Date?

    /// The sun's height, in degrees, under which the time and the card wear light ink: the middle of civil twilight.
    private static let dusk = -2.5
    /// How long the sky behind the name has to ask for the other ink before it gets it, in seconds.
    private static let hold = 55.0

    public static let dark = SIMD3<Double>(12, 24, 38) / 255, light = SIMD3<Double>(244, 248, 251) / 255
    private static let deep = SIMD3<Double>(4, 10, 22) / 255, white = SIMD3<Double>(1, 1, 1), dim = SIMD3<Double>(198, 207, 221) / 255

    public init() {}

    public func see(_ look: SkyLook) {
        func clamp(_ v: Double, _ low: Double, _ high: Double) -> Double { min(high, max(low, v)) }
        func smooth(_ from: Double, _ to: Double, _ v: Double) -> Double { let t = clamp((v - from) / (to - from), 0, 1); return t * t * (3 - 2 * t) }
        func mix(_ a: SIMD3<Double>, _ b: SIMD3<Double>, _ t: Double) -> SIMD3<Double> { a + (b - a) * t }
        func luma(_ c: SIMD3<Double>) -> Double { 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z }
        /// In steps: a sky that changes a little all the time must not repaint the face each time.
        func step(_ v: Double, _ size: Double) -> Double { (v / size).rounded() * size }
        func step(_ c: SIMD3<Double>, _ size: Double) -> SIMD3<Double> { SIMD3(step(c.x, size), step(c.y, size), step(c.z, size)) }
        func set<T: Equatable>(_ path: ReferenceWritableKeyPath<FaceInk, T>, _ value: T) { if self[keyPath: path] != value { self[keyPath: path] = value } }

        set(\.isSunUp, look.sunHeight > 0)
        // It turns at a height of the sun, which passes any height twice a day, where a brightness can hover all evening.
        let isNight = look.sunHeight < Self.dusk + (hasSeen ? (isDark ? 0.3 : -0.3) : 0)
        // A storm at noon can be darker than dusk. Under about half, white digits need less help than dark ones.
        isStorm = !isNight && look.light < (isStorm ? 0.56 : 0.5)
        set(\.isDark, isNight || isStorm)

        // The time stands on the sky itself. Where that is uneven it is calmed by as much as it is uneven, and where it is
        // neither dark nor bright it is helped by as much as the ink needs.
        let foot = look.left, uneven = foot.max - foot.min
        if isDark {
            let by = clamp(max((uneven - 0.1) * 1.2, 1 - 0.42 / max(foot.max + uneven / 4, 0.01)), 0, 0.6)
            set(\.shade, Shade(colour: step(mix(look.ground, Self.deep, 0.7), 0.024), amount: step(by, 0.04)))
        } else {
            let mist = mix(look.ground, Self.white, 0.72), worst = max(0, foot.min - uneven / 4)
            let by = clamp(max((uneven - 0.1) * 1.2, (0.56 - worst) / max(luma(mist) - worst, 0.01)), 0, 0.7)
            set(\.shade, Shade(colour: step(mist, 0.024), amount: step(by, 0.04)))
        }

        let top = look.name, wants = top.mean < 0.5 + (hasSeen ? (isNameLight ? 0.02 : -0.02) : 0)
        if wants == isNameLight { turns = nil } else {
            let since = turns ?? Date()
            turns = since
            if !hasSeen || abs(top.mean - 0.5) > 0.12 || Date().timeIntervalSince(since) > Self.hold {
                isNameLight = wants
                turns = nil
            }
        }
        let by = clamp(isNameLight ? 1 - 0.5 / max(top.max, 0.01) : (0.56 - top.min) * 1.6, 0, 0.55)
        set(\.nameShade, Shade(colour: step(mix(look.top, isNameLight ? Self.deep : Self.white, 0.45), 0.024), amount: step(by, 0.05)))
        set(\.nameHalo, step(clamp((isNameLight ? 0.36 : 0.5) + (top.max - top.min) * 0.4, 0, 0.7), 0.05))
        set(\.paper, step(mix(Self.dim, Self.white, smooth(0.2, 0.7, look.light)), 0.012))
        hasSeen = true
    }
}

extension Color {
    public init(_ colour: SIMD3<Double>) { self.init(.sRGB, red: colour.x, green: colour.y, blue: colour.z) }
}

extension View {
    /// Words that stand straight on the sky: a halo of the other ink, and a soft shade of the sky's own making behind them.
    public func standsOnSky(isLight: Bool, halo: Double, size: CGFloat, shade: FaceInk.Shade, reach: CGSize) -> some View {
        let glow = isLight ? Color(.sRGB, red: 4 / 255, green: 12 / 255, blue: 28 / 255) : .white
        return foregroundStyle(Color(isLight ? FaceInk.light : FaceInk.dark))
            .shadow(color: glow.opacity(halo), radius: size * 0.25)
            .background {
                if shade.amount > 0 {
                    // An ellipse that reaches beyond the words and has no edge.
                    GeometryReader { box in
                        let width = box.size.width + reach.width * 2, height = box.size.height + reach.height * 2
                        EllipticalGradient(stops: [
                            .init(color: Color(shade.colour), location: 0.3), .init(color: Color(shade.colour).opacity(0.82), location: 0.48),
                            .init(color: Color(shade.colour).opacity(0.5), location: 0.66), .init(color: Color(shade.colour).opacity(0.2), location: 0.84),
                            .init(color: Color(shade.colour).opacity(0), location: 1),
                        ], center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
                            .frame(width: width, height: height).offset(x: -reach.width, y: -reach.height).opacity(shade.amount)
                    }
                    .allowsHitTesting(false)
                }
            }
    }
}
