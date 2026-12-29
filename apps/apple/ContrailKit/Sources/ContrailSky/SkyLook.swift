/// What a picture is like, for whoever puts words in front of it. Lightness goes from 0 to 1, and colours are red, green and
/// blue from 0 to 1.
public struct SkyLook: Equatable, Sendable {
    /// The darkest, the brightest and the middle lightness of a part of the picture.
    public struct Place: Equatable, Sendable {
        public var min, max, mean: Double
        public init(min: Double, max: Double, mean: Double) {
            self.min = min
            self.max = max
            self.mean = mean
        }
    }

    /// How light the lower third of the picture is, and its colour.
    public var light: Double, ground: SIMD3<Double>
    /// The colour at the top of the picture.
    public var top: SIMD3<Double>
    /// Behind the name at the top left, behind the time low on the left, and behind the card low on the right.
    public var name, left, right: Place
    /// Degrees above the horizon.
    public var sunHeight: Double

    public init(light: Double, ground: SIMD3<Double>, top: SIMD3<Double>, name: Place, left: Place, right: Place, sunHeight: Double) {
        self.light = light
        self.ground = ground
        self.top = top
        self.name = name
        self.left = left
        self.right = right
        self.sunHeight = sunHeight
    }

    /// Where a face has words, as shares of the picture: left, right, top, bottom.
    private static let words: [(Double, Double, Double, Double)] = [(0.03, 0.2, 0.02, 0.12), (0, 0.36, 0.77, 0.93), (0.66, 1, 0.5, 0.95)]

    /// Reads a tiny copy of a picture, about 64 pixels wide.
    ///
    /// - Parameter pixels: red, green, blue and one more, from the top left.
    public init(pixels: [UInt8], width: Int, height: Int, sunHeight: Double) {
        var low = SIMD3<Double>(), lowCount = 0.0, high = SIMD3<Double>(), highCount = 0.0
        var places = Self.words.map { _ in (min: 1.0, max: 0.0, sum: 0.0, count: 0.0) }
        for row in 0..<height {
            for column in 0..<width {
                let i = (row * width + column) * 4, colour = SIMD3(Double(pixels[i]), Double(pixels[i + 1]), Double(pixels[i + 2])) / 255
                let x = (Double(column) + 0.5) / Double(width), y = (Double(row) + 0.5) / Double(height), l = luma(colour)
                if y > 2.0 / 3 { (low, lowCount) = (low + colour, lowCount + 1) }
                if y < 0.08 { (high, highCount) = (high + colour, highCount + 1) }
                for (at, place) in Self.words.enumerated() where x >= place.0 && x <= place.1 && y >= place.2 && y <= place.3 {
                    places[at] = (Swift.min(places[at].min, l), Swift.max(places[at].max, l), places[at].sum + l, places[at].count + 1)
                }
            }
        }
        let ground = low / Swift.max(1, lowCount), found = places.map { $0.count == 0 ? Place(min: 0, max: 0, mean: 0) : Place(min: $0.min, max: $0.max, mean: $0.sum / $0.count) }
        self.init(light: luma(ground), ground: ground, top: high / Swift.max(1, highCount), name: found[0], left: found[1], right: found[2], sunHeight: sunHeight)
    }

    /// What it is like before there is a picture, by how high the sun stands.
    public static func guess(sunHeight: Double) -> SkyLook {
        let day = clamp((sunHeight + 8) / 16), low = SIMD3(0.03 + 0.6 * day, 0.05 + 0.66 * day, 0.1 + 0.68 * day), top = SIMD3(0.02 + 0.18 * day, 0.03 + 0.34 * day, 0.08 + 0.52 * day)
        let l = luma(low), t = luma(top), foot = Place(min: l * 0.8, max: Swift.min(1, l * 1.15), mean: l)
        return SkyLook(light: l, ground: low, top: top, name: Place(min: t * 0.8, max: t * 1.2, mean: t), left: foot, right: foot, sunHeight: sunHeight)
    }
}
