import ContrailSky
import SwiftUI

/// What the face of the home screen wears, from what the sky behind it looks like: dark ink on a bright sky and light ink
/// on a deep one, paper by day and smoked glass from dusk, and as much shade behind the words as the sky there asks for. `Inks`
/// has the rules.
@MainActor @Observable
public final class FaceInk {
    private var ink = Ink()
    @ObservationIgnored private var inks = Inks()

    /// Light ink for the time and the card, and smoked glass under its words.
    var isDark: Bool { ink.isLight }
    var shade: Ink.Shade { ink.shade }
    /// Light ink for the name, which goes by its own corner of the sky: that is much deeper than the foot at noon.
    public var isNameLight: Bool { ink.isNameLight }
    var nameShade: Ink.Shade { ink.nameShade }
    var nameHalo: Double { ink.nameHalo }
    /// Paper by day, and the same paper by moonlight.
    var paper: SIMD3<Double> { ink.paper }

    public static let dark = Tokens.Sheet.faceDark, light = Tokens.Sheet.faceLight

    public init() {}

    /// - Parameter moves: whether the sky changes by itself.
    public func see(_ look: SkyLook, moves: Bool) {
        let next = inks.see(look, moves: moves, now: Date().timeIntervalSince1970)
        if next != ink { ink = next }
    }
}

extension Color {
    public init(_ colour: SIMD3<Double>) { self.init(.sRGB, red: colour.x, green: colour.y, blue: colour.z) }
}

extension View {
    /// Words that stand straight on the sky: a halo of the other ink, and a soft shade of the sky's own making behind them.
    ///
    /// - Parameter isSmall: small letters, which the edge of a cloud can run right through. They have a second halo, close in.
    public func standsOnSky(isLight: Bool, halo: Double, size: CGFloat, shade: Ink.Shade, reach: CGSize, isSmall: Bool = false) -> some View {
        let glow = isLight ? Color(Tokens.Sheet.faceHalo) : .white
        return foregroundStyle(Color(isLight ? FaceInk.light : FaceInk.dark))
            .shadow(color: glow.opacity(isSmall && isLight ? halo / 2 : 0), radius: size * 0.08)
            .shadow(color: glow.opacity(halo), radius: size * 0.25)
            .background {
                if shade.amount > 0 {
                    // An ellipse that reaches beyond the words and has no edge.
                    GeometryReader { box in
                        let width = box.size.width + reach.width * 2, height = box.size.height + reach.height * 2
                        EllipticalGradient(stops: [
                            .init(color: Color(shade.colour), location: 0.38), .init(color: Color(shade.colour).opacity(0.84), location: 0.54),
                            .init(color: Color(shade.colour).opacity(0.5), location: 0.7), .init(color: Color(shade.colour).opacity(0.18), location: 0.86),
                            .init(color: Color(shade.colour).opacity(0), location: 1),
                        ], center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
                            .frame(width: width, height: height).offset(x: -reach.width, y: -reach.height).opacity(shade.amount)
                    }
                    .allowsHitTesting(false)
                }
            }
    }
}
