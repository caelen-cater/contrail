import Foundation

/// The noise every cloud is made from: 256 by 256 random numbers, the same on every start. Its green is its red moved by
/// (37, 17), which lets the shader read noise in three directions with a single look.
enum Noise {
    static let side = 256

    static func grain() -> [UInt8] {
        var out = [UInt8](repeating: 0, count: side * side * 4), seed: UInt32 = 20_261_224
        for i in out.indices {
            seed = seed &* 1_664_525 &+ 1_013_904_223
            out[i] = UInt8(seed >> 24)
        }
        for y in 0..<side {
            for x in 0..<side { out[(y * side + x) * 4 + 1] = out[(((y + 17) & 255) * side + ((x + 37) & 255)) * 4] }
        }
        return out
    }
}

/// The shapes of the clouds, worked out once, so that the shader can read several sizes of noise with a single look. The
/// picture is 1024 by 512 and holds fields of 256 by 256 side by side: where the low heaps stand and how strongly, what
/// frays the edge of any cloud, and the cloudlets of the middle deck. It is read pixel by pixel, and each pixel carries
/// its neighbours with it: red itself, green the one to its right, blue the one below, alpha both.
struct Shapes: Sendable {
    static let width = 1024, height = 512
    private static let side = 256, flock = 22

    var picture: [UInt8]
    /// How much of the sky lies under heaps when they grow only where their field is at least this strong.
    private var levels: [Double]

    /// The strength the field of the heaps needs so that this share of the sky lies under them.
    func strength(for share: Double) -> Double {
        var v = 255
        while v > 0, levels[v] < share { v -= 1 }
        return Double(v) / 255
    }

    private struct Rolls {
        var state: UInt32 = 77001
        mutating func roll() -> Double {
            state = state &* 1_664_525 &+ 1_013_904_223
            return Double(state >> 8) / 16_777_216
        }
    }

    init() {
        let side = Self.side
        var rolls = Rolls()
        picture = [UInt8](repeating: 0, count: Self.width * Self.height * 4)

        /// A field of noise at several sizes: cells across, weight, how much of it is folded over into round bumps with
        /// creases between them.
        func noise(_ sizes: [(Int, Double, Double)]) -> [Float] {
            var field = [Float](repeating: 0, count: side * side)
            for (cells, weight, fold) in sizes {
                let slopes = (0..<cells * cells).map { _ -> SIMD2<Double> in
                    let turn = rolls.roll() * .pi * 2
                    return SIMD2(Double(Float(cos(turn))), Double(Float(sin(turn))))
                }
                let step = Double(cells) / Double(side)
                func ease(_ f: Double) -> Double { f * f * f * (f * (f * 6 - 15) + 10) }
                field.withUnsafeMutableBufferPointer { field in
                    slopes.withUnsafeBufferPointer { slopes in
                        for y in 0..<side {
                            let v = Double(y) * step, j = Int(v), fv = v - Double(j), sv = ease(fv), r0 = j * cells, r1 = (j + 1) % cells * cells
                            for x in 0..<side {
                                let u = Double(x) * step, i = Int(u), fu = u - Double(i), su = ease(fu), i1 = (i + 1) % cells
                                let a = slopes[r0 + i].x * fu + slopes[r0 + i].y * fv, b = slopes[r0 + i1].x * (fu - 1) + slopes[r0 + i1].y * fv
                                let c = slopes[r1 + i].x * fu + slopes[r1 + i].y * (fv - 1), d = slopes[r1 + i1].x * (fu - 1) + slopes[r1 + i1].y * (fv - 1)
                                let wave = Double(Float(a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv)) * 2.4
                                let more = weight * (wave + fold * (abs(wave) * 1.7 - 0.5 - wave))
                                field[y * side + x] = Float(Double(field[y * side + x]) + more)
                            }
                        }
                    }
                }
            }
            return field
        }

        /// Keeps a field as eight bits between its least and its most, and says how many of its pixels have each.
        func keep(_ field: [Float], at left: Int, into picture: inout [UInt8]) -> [Int] {
            let least = field.min()!, most = field.max()!
            var counts = [Int](repeating: 0, count: 256)
            let level = field.map { value -> UInt8 in
                let v = UInt8((255 * (Double(value) - Double(least)) / (Double(most) - Double(least)) + 0.5).rounded(.down))
                counts[Int(v)] += 1
                return v
            }
            for y in 0..<side {
                let down = (y + 1) % side * side
                for x in 0..<side {
                    let right = (x + 1) % side, at = (y * Self.width + left + x) * 4
                    picture[at] = level[y * side + x]
                    picture[at + 1] = level[y * side + right]
                    picture[at + 2] = level[down + x]
                    picture[at + 3] = level[down + right]
                }
            }
            return counts
        }

        let counts = keep(noise([(3, 0.5, 0), (7, 1, 0), (13, 0.62, 0.3)]), at: 0, into: &picture)
        levels = [Double](repeating: 0, count: 256)
        var above = 0
        for v in stride(from: 255, through: 0, by: -1) {
            above += counts[v]
            levels[v] = Double(above) / Double(side * side)
        }
        _ = keep(noise([(4, 1, 0.6), (8, 0.6, 0.7), (16, 0.36, 0.7), (32, 0.2, 0.7), (64, 0.1, 0.7)]), at: 256, into: &picture)

        // The flock: a cloudlet is a dome, widest where it is highest, a little longer one way than the other and turned
        // as it likes. Where two meet, the higher one counts, which leaves a crease between them.
        var flock = noise([(19, 0.08, 0.6), (41, 0.055, 0.6)])
        let clumps = noise([(3, 0.5, 0), (7, 0.5, 0)]), grid = Self.flock
        struct Cell { var x, y, high, a, b, c, d: Double }
        let cells = (0..<grid * grid).map { i -> Cell in
            let x = 0.5 + (rolls.roll() - 0.5) * 0.8, y = 0.5 + (rolls.roll() - 0.5) * 0.8
            let row = Int((Double(i / grid) + y) * Double(side) / Double(grid)) % side, column = Int((Double(i % grid) + x) * Double(side) / Double(grid)) % side
            let here = Double(clumps[row * side + column]), high = clamp(0.8 + here * 1.6) * (0.5 + 0.5 * rolls.roll())
            let wide = 0.34 + 0.36 * high, long = 1 + 0.6 * rolls.roll(), turn = rolls.roll() * .pi
            func kept(_ value: Double) -> Double { Double(Float(value)) }
            return Cell(
                x: kept(x), y: kept(y), high: kept(high), a: kept(cos(turn) / (wide * long)), b: kept(sin(turn) / (wide * long)),
                c: kept(-sin(turn) / wide), d: kept(cos(turn) / wide)
            )
        }
        flock.withUnsafeMutableBufferPointer { flock in
            cells.withUnsafeBufferPointer { cells in
                for y in 0..<side {
                    let v = Double(y) * Double(grid) / Double(side), j = Int(v)
                    for x in 0..<side {
                        let u = Double(x) * Double(grid) / Double(side), k = Int(u)
                        var top = 0.0
                        for cj in j - 1...j + 1 {
                            for ci in k - 1...k + 1 {
                                let cell = cells[(cj + grid) % grid * grid + (ci + grid) % grid]
                                let dx = Double(ci) + cell.x - u, dy = Double(cj) + cell.y - v
                                let p = cell.a * dx + cell.b * dy, q = cell.c * dx + cell.d * dy
                                top = max(top, cell.high * (1 - p * p - q * q))
                            }
                        }
                        flock[y * side + x] = Float(Double(flock[y * side + x]) + top)
                    }
                }
            }
        }
        _ = keep(flock, at: 512, into: &picture)
    }
}
