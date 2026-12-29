import Foundation
import Testing
@testable import ContrailSky

/// What the words in front of the sky wear.
@Suite struct InkTests {
    /// - Parameters:
    ///   - foot: how light it is behind the time, from and to.
    private func look(sun: Double, light: Double, foot: ClosedRange<Double>? = nil, name: ClosedRange<Double> = 0.4...0.4) -> SkyLook {
        func place(_ v: ClosedRange<Double>) -> SkyLook.Place { .init(min: v.lowerBound, max: v.upperBound, mean: (v.lowerBound + v.upperBound) / 2) }
        let grey = SIMD3(light, light, light), foot = place(foot ?? light...light)
        return SkyLook(light: light, ground: grey, top: grey / 2, name: place(name), left: foot, right: foot, sunHeight: sun)
    }

    @Test func lightInkFromDuskOnAndDarkInkByDay() {
        var inks = Inks()
        #expect(!inks.see(look(sun: 30, light: 0.8), moves: false, now: 0).isLight)
        #expect(inks.ink?.shade.amount == 0 && inks.ink?.paper == SIMD3(1, 1, 1), "a bright and even sky needs no help")
        #expect(!inks.see(look(sun: -2.6, light: 0.3, foot: 0.6...0.6), moves: false, now: 1).isLight, "it turns a little later than the height where it would begin")
        #expect(inks.see(look(sun: -2.9, light: 0.3), moves: false, now: 2).isLight)
        #expect(inks.see(look(sun: -2.4, light: 0.3), moves: false, now: 3).isLight)
        #expect(!inks.see(look(sun: -2.1, light: 0.8), moves: false, now: 4).isLight)
    }

    @Test func aDayAsDarkAsNightWearsItsInkAndACloudThatDriftsByDoesNotFlipIt() {
        var inks = Inks()
        #expect(inks.see(look(sun: 40, light: 0.15), moves: true, now: 0).isLight, "a storm from the start")
        inks = Inks()
        #expect(!inks.see(look(sun: 40, light: 0.7), moves: true, now: 0).isLight)
        let grey = look(sun: 40, light: 0.42)
        #expect(!inks.see(grey, moves: true, now: 1).isLight)
        #expect(!inks.see(look(sun: 40, light: 0.7), moves: true, now: 11).isLight)
        #expect(!inks.see(grey, moves: true, now: 12).isLight, "it has to ask again from the beginning")
        #expect(!inks.see(grey, moves: true, now: 13).isLight)
        #expect(inks.see(grey, moves: true, now: 100).isLight, "it has lasted")
        inks = Inks()
        inks.see(look(sun: 40, light: 0.7), moves: false, now: 0)
        #expect(inks.see(grey, moves: false, now: 1).isLight, "in a picture nothing drifts by")
    }

    @Test func theNameGoesByItsOwnCorner() {
        var inks = Inks()
        #expect(inks.see(look(sun: 40, light: 0.8, name: 0.5...0.6), moves: true, now: 0).isNameLight)
        #expect(inks.see(look(sun: 40, light: 0.8, name: 0.62...0.66), moves: true, now: 1).isNameLight, "a cloud")
        #expect(!inks.see(look(sun: 40, light: 0.8, name: 0.62...0.66), moves: true, now: 57).isNameLight)
        #expect(inks.see(look(sun: 40, light: 0.8, name: 0.2...0.3), moves: true, now: 58).isNameLight, "too deep to wait")
    }

    /// Large letters on the middle of the sky behind them with its shade, and without the halo, which helps them further.
    @Test func wordsCanBeReadOnEverySkyThatTheFinishedPicturesShow() throws {
        struct Row: Decodable { struct Look: Decodable { struct Corners: Decodable { struct Place: Decodable { let min, max, mean: Double }; let name, left, right: Place }; let light: Double, ground, top: [Double], corners: Corners }; let file: String, height: Double, look: Look }
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../../apps/receiver-linux/ui/screens/sky/stills/list.js").standardized
        let text = try String(contentsOf: file, encoding: .utf8), rows = try JSONDecoder().decode([Row].self, from: Data(text[text.firstIndex(of: "[")!...text.lastIndex(of: "]")!].utf8))
        func linear(_ v: Double) -> Double { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        func contrast(_ a: Double, _ b: Double) -> Double { (max(linear(a), linear(b)) + 0.05) / (min(linear(a), linear(b)) + 0.05) }
        for row in rows {
            func place(_ of: Row.Look.Corners.Place) -> SkyLook.Place { .init(min: of.min, max: of.max, mean: of.mean) }
            let l = row.look, look = SkyLook(
                light: l.light, ground: SIMD3(l.ground[0], l.ground[1], l.ground[2]), top: SIMD3(l.top[0], l.top[1], l.top[2]), name: place(l.corners.name), left: place(l.corners.left),
                right: place(l.corners.right), sunHeight: row.height
            )
            var inks = Inks()
            let ink = inks.see(look, moves: false, now: 0)
            let time = luma(ink.isLight ? SIMD3(244, 248, 251) / 255 : SIMD3(12, 24, 38) / 255), behind = mix(l.corners.left.mean, luma(ink.shade.colour), ink.shade.amount)
            #expect(contrast(time, behind) > 3.2, "\(row.file): the time at \(contrast(time, behind))")
            let name = luma(ink.isNameLight ? SIMD3(244, 248, 251) / 255 : SIMD3(12, 24, 38) / 255), over = mix(l.corners.name.mean, luma(ink.nameShade.colour), ink.nameShade.amount)
            #expect(contrast(name, over) > 3.2, "\(row.file): the name at \(contrast(name, over))")
        }
    }
}
