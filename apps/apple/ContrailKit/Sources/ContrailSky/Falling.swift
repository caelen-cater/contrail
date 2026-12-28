import Foundation

/// Rain, drizzle and snow in front of the sky: one tile of streaks or flakes, drawn once, which the shader lays over the
/// picture twice, at two sizes and two speeds. With restraint: this is a living room.
enum Falling {
    enum Kind: Sendable { case rain, drizzle, snow }

    /// How wide and tall a tile is, in pixels of a display 720 high, and per sheet how large it is drawn, how fast it falls
    /// in pixels a second, and how strongly it shows.
    private static func shape(_ kind: Kind) -> (width: Double, height: Double, sheets: [(Double, Double, Double)]) {
        switch kind {
        case .rain: (384, 640, [(0.7, 400, 0.6), (1.15, 620, 0.8)])
        case .drizzle: (384, 384, [(0.6, 210, 0.55), (0.95, 300, 0.7)])
        case .snow: (512, 512, [(0.9, 30, 0.72), (2.4, 66, 0.62)])
        }
    }

    // What a tile holds, a row for each sort: how many, the least length (rain) or radius (snow) and how much more it may
    // be, the least strength and how much more, the least width (rain) and how much more.
    private static func sorts(_ kind: Kind) -> [(Int, Double, Double, Double, Double, Double, Double)] {
        switch kind {
        // Most of the rain is far, fine and faint. A few drops pass close by.
        case .rain: [(64, 26, 34, 0.07, 0.11, 0.7, 0.3), (26, 50, 60, 0.14, 0.2, 0.9, 0.5), (5, 110, 80, 0.24, 0.2, 1.4, 0.6)]
        case .drizzle: [(70, 10, 14, 0.14, 0.16, 0.7, 0.2), (20, 18, 18, 0.2, 0.18, 0.8, 0.3)]
        // Small flakes, and a few large soft ones that on the second sheet are the flakes before one's eyes.
        case .snow: [(50, 1.7, 1.2, 0.32, 0.3, 0, 0), (18, 2.8, 1.8, 0.28, 0.24, 0, 0)]
        }
    }

    /// The tile: one number a pixel. Its sides come round, so that it can be laid side by side without a seam.
    static func tile(_ kind: Kind) -> (pixels: [UInt8], width: Int, height: Int) {
        let shape = shape(kind), (w, h) = kind == .rain ? (256, 512) : kind == .drizzle ? (256, 256) : (512, 512)
        var sum = [Double](repeating: 0, count: w * h), state: UInt32 = kind == .snow ? 23 : 11
        func roll() -> Double {
            state = state &* 1_664_525 &+ 1_013_904_223
            return Double(state >> 8) / 16_777_216
        }
        let across = Double(w) / shape.width, down = Double(h) / shape.height
        /// Adds something within a box around a place, on every side of the seam.
        func add(_ x: Double, _ y: Double, _ reachX: Double, _ reachY: Double, _ strength: (Double, Double) -> Double) {
            for row in Int((y - reachY).rounded(.down))...Int((y + reachY).rounded(.up)) {
                for column in Int((x - reachX).rounded(.down))...Int((x + reachX).rounded(.up)) {
                    let more = strength(Double(column) + 0.5 - x, Double(row) + 0.5 - y)
                    if more > 0 { sum[((row % h) + h) % h * w + ((column % w) + w) % w] += more }
                }
            }
        }
        for (count, least, more, faint, brighter, fine, wider) in sorts(kind) {
            for _ in 0..<count {
                let x = roll() * shape.width, y = roll() * shape.height, size = least + roll() * more, strong = faint + roll() * brighter
                if kind == .snow {
                    // A flake is not a ball, and it is on its way down: two or three soft dots that run into one, each a
                    // little taller than it is wide. A point of light would be a star.
                    let dots = [
                        (0, 0, size), ((roll() - 0.5) * size, (roll() - 0.5) * size, size * 0.7),
                        ((roll() - 0.5) * size * 1.4, (roll() - 0.5) * size * 1.4, size * 0.55),
                    ]
                    for (ox, oy, r) in dots {
                        let reach = r * 1.7
                        add((x + ox) * across, (y + oy) * down, reach * across, reach * 1.4 * down) { dx, dy in
                            let d = Vector2(dx / across, dy / down / 1.4), far = length(d) / reach
                            return far >= 1 ? 0 : strong * (far < 0.4 ? mix(0.6, 0.42, far / 0.4) : mix(0.42, 0, (far - 0.4) / 0.6))
                        }
                    }
                } else {
                    let wide = (fine + roll() * wider) * across
                    add(x * across, (y + size / 2) * down, wide / 2 + 1, size / 2 * down) { dx, dy in
                        // As much of the pixel as the line covers, and brightest near the lower end of the streak.
                        let covered = clamp(min(dx + 0.5, wide / 2) - max(dx - 0.5, -wide / 2)), along = clamp((dy / down + size / 2) / size)
                        return covered * strong * (along < 0.8 ? along / 0.8 : (1 - along) / 0.2)
                    }
                }
            }
        }
        return (sum.map { UInt8(clamp($0) * 255 + 0.5) }, w, h)
    }

    /// What the display's shader needs to let it fall.
    static func numbers(_ kind: Kind, _ sky: Sky, t: Double, moves: Bool, width: Double, height: Double) -> [String: [SIMD4<Float>]] {
        let amount = kind == .snow ? sky.snow : sky.rain, unit = height / 720, shape = shape(kind)
        let steady = kind == .rain ? 0.35 + amount * 0.65 : kind == .drizzle ? 0.45 + amount : 0.4 + amount * 0.6
        // It sets in and lets up, and is never there at a stroke.
        let strength = min(1, amount / 0.18) * min(1, steady * (moves ? 1 : 0.8))
        let across = Camera.toCamera(sky.wind, sky.turn).x, lean = -clamp(across / 0.008, -1, 1) * 0.36 * (kind == .snow ? 0.6 : 1)
        let sheets = shape.sheets.enumerated().map { i, sheet -> SIMD4<Float> in
            let tall = shape.height * sheet.0 * unit, gone = moves ? fraction(t * sheet.1 * unit / tall) : 0
            // The tile's first row is its top, and the picture is counted from the foot: hence the two minus signs. Snow is
            // counted backwards across as well, which is how the shader knows it from rain: it wanders as it falls.
            // A sky that stands still has one sheet of rain, or it would look like scratches.
            let shows = i == 1 && !moves && kind != .snow ? 0 : sheet.2 * strength
            return SIMD4(Float((kind == .snow ? -1 : 1) / (shape.width * sheet.0 * unit)), Float(-1 / tall), Float(-gone), Float(shows))
        }
        let ink = kind == .snow ? SIMD4<Float>(1, 1, 1, 0) : SIMD4<Float>(222.0 / 255, 234.0 / 255, 1, 0)
        return ["uLean": [SIMD4(Float(cos(lean)), Float(sin(lean)), 0, 0)], "uInk": [ink], "uSheet": sheets]
    }
}
