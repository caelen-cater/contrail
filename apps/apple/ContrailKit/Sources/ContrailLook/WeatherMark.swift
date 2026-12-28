import SwiftUI

/// The weather in a word or two and one small drawing, from a WMO code. The drawings are lines of one weight with round
/// ends, on a grid of 24: a solid cloud beside thin digits would be the heaviest thing on the display. They are those of
/// the receiver for Linux (apps/receiver-linux/ui/screens/sky/face/weather.js).
public struct WeatherMark: View {
    private let art: Art, isDay: Bool, colour: Color

    public init?(code: Int, isDay: Bool, colour: Color) {
        guard let kind = Self.kinds[code] else { return nil }
        art = kind.0
        self.isDay = isDay
        self.colour = colour
    }

    public static func words(code: Int, isDay: Bool) -> String? { kinds[code].map { isDay ? $0.1 : $0.2 ?? $0.1 } }

    enum Art { case clear, few, partly, overcast, fog, drizzle, rain, downpour, sleet, snow, showers, flurries, thunder, hail }
    /// The drawing, then the words by day, and those by night where they are others.
    private static let kinds: [Int: (Art, String, String?)] = [
        0: (.clear, "Sunny", "Clear"), 1: (.few, "Mostly sunny", "Mostly clear"), 2: (.partly, "Partly cloudy", nil), 3: (.overcast, "Overcast", nil),
        45: (.fog, "Fog", nil), 48: (.fog, "Freezing fog", nil), 51: (.drizzle, "Light drizzle", nil), 53: (.drizzle, "Drizzle", nil),
        55: (.drizzle, "Heavy drizzle", nil), 56: (.sleet, "Freezing drizzle", nil), 57: (.sleet, "Freezing drizzle", nil),
        61: (.rain, "Light rain", nil), 63: (.rain, "Rain", nil), 65: (.downpour, "Heavy rain", nil), 66: (.sleet, "Freezing rain", nil),
        67: (.sleet, "Freezing rain", nil), 71: (.snow, "Light snow", nil), 73: (.snow, "Snow", nil), 75: (.snow, "Heavy snow", nil),
        77: (.snow, "Snow grains", nil), 80: (.showers, "Light showers", nil), 81: (.showers, "Showers", nil), 82: (.showers, "Heavy showers", nil),
        85: (.flurries, "Snow showers", nil), 86: (.flurries, "Heavy snow showers", nil), 95: (.thunder, "Thunderstorm", nil),
        96: (.hail, "Thunder and hail", nil), 99: (.hail, "Thunder and hail", nil),
    ]

    public var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 24, y: size.height / 24)
            draw(&context)
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    /// The weight of every line: a little more than the stem of the temperature beside it.
    private static let line: CGFloat = 1.85

    private func stroke(_ context: GraphicsContext, _ path: Path, _ width: CGFloat = line) {
        context.stroke(path, with: .color(colour), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    /// The outline of a cloud: three lobes on a flat foot.
    private static func cloud(_ x: CGFloat = 0, _ y: CGFloat = 0, _ k: CGFloat = 1) -> Path {
        typealias Lobe = (x: CGFloat, y: CGFloat, r: CGFloat)
        func at(_ cx: CGFloat, _ cy: CGFloat, _ r: CGFloat) -> Lobe { (x + cx * k, y + cy * k, r * k) }
        let left = at(7.1, 14.7, 3.8), top = at(11.5, 11.5, 4.9), right = at(16.8, 14.2, 4.3), foot = y + 18.5 * k
        /// Where two circles cross, the upper of the two points.
        func crossing(_ a: Lobe, _ b: Lobe) -> CGPoint {
            let dx = b.x - a.x, dy = b.y - a.y, d = hypot(dx, dy), along = (a.r * a.r - b.r * b.r + d * d) / (2 * d)
            let half = max(0, a.r * a.r - along * along).squareRoot(), mx = a.x + dx * along / d, my = a.y + dy * along / d
            let one = CGPoint(x: mx + dy * half / d, y: my - dx * half / d), two = CGPoint(x: mx - dy * half / d, y: my + dx * half / d)
            return one.y < two.y ? one : two
        }
        func angle(_ lobe: Lobe, _ to: CGPoint) -> Angle { .radians(atan2(to.y - lobe.y, to.x - lobe.x)) }
        let one = crossing(left, top), two = crossing(top, right), start = CGPoint(x: left.x, y: foot), end = CGPoint(x: right.x, y: foot)
        var path = Path()
        path.move(to: end)
        path.addLine(to: start)
        // Clockwise as it is seen, which is the other way round for a picture whose y goes down.
        for (lobe, from, to) in [(left, start, one), (top, one, two), (right, two, end)] {
            path.addArc(center: CGPoint(x: lobe.x, y: lobe.y), radius: lobe.r, startAngle: angle(lobe, from), endAngle: angle(lobe, to), clockwise: false)
        }
        path.closeSubpath()
        return path
    }

    /// A ring and eight rays. `hidden` are the rays that something stands in front of, counted clockwise from the right.
    private static func sun(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat, _ from: CGFloat, _ to: CGFloat, hidden: Set<Int> = []) -> Path {
        var path = Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
        for i in 0..<8 where !hidden.contains(i) {
            let c = cos(CGFloat(i) * .pi / 4), s = sin(CGFloat(i) * .pi / 4)
            path.move(to: CGPoint(x: x + c * from, y: y + s * from))
            path.addLine(to: CGPoint(x: x + c * to, y: y + s * to))
        }
        return path
    }

    /// The outline of a disc with a bite taken out of it by another. `turn` is where the bite is, in radians.
    private static func moon(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat, _ turn: CGFloat = -0.7) -> Path {
        let bx = x + cos(turn) * r * 0.62, by = y + sin(turn) * r * 0.62, br = r * 0.84, dx = bx - x, dy = by - y, d = hypot(dx, dy)
        let along = (r * r - br * br + d * d) / (2 * d), half = (r * r - along * along).squareRoot(), mx = x + dx * along / d, my = y + dy * along / d
        let a = CGPoint(x: mx + dy * half / d, y: my - dx * half / d), z = CGPoint(x: mx - dy * half / d, y: my + dx * half / d)
        var path = Path()
        path.addArc(center: CGPoint(x: x, y: y), radius: r, startAngle: .radians(atan2(z.y - y, z.x - x)), endAngle: .radians(atan2(a.y - y, a.x - x)), clockwise: false)
        path.addArc(center: CGPoint(x: bx, y: by), radius: br, startAngle: .radians(atan2(a.y - by, a.x - bx)), endAngle: .radians(atan2(z.y - by, z.x - bx)), clockwise: true)
        path.closeSubpath()
        return path
    }

    /// Draws something with a gap where a cloud passes before it, and then the cloud: two shapes that never touch.
    private func before(_ context: GraphicsContext, _ behind: Path, _ cloud: Path) {
        context.drawLayer { layer in
            stroke(layer, behind)
            layer.blendMode = .destinationOut
            layer.fill(cloud, with: .color(.black))
            layer.stroke(cloud, with: .color(.black), style: StrokeStyle(lineWidth: Self.line + 2.7, lineJoin: .round))
        }
        stroke(context, cloud)
    }

    private func lit(_ context: GraphicsContext, high: Bool) {
        let behind = isDay ? Self.sun(8.3, high ? 7.2 : 8.6, 3.1, 5.6, 7.3, hidden: [0, 1, 2]) : Self.moon(8.6, high ? 7 : 8.4, 5.4, -0.55)
        before(context, behind, Self.cloud(3.2, high ? -0.6 : 2.6, 0.84))
    }

    private func fall(_ context: GraphicsContext, _ xs: [CGFloat], _ y: CGFloat, _ length: CGFloat) {
        var path = Path()
        for x in xs {
            path.move(to: CGPoint(x: x, y: y))
            path.addLine(to: CGPoint(x: x - length * 0.34, y: y + length))
        }
        stroke(context, path)
    }

    private func dots(_ context: GraphicsContext, _ points: [(CGFloat, CGFloat)]) {
        for (x, y) in points { context.fill(Path(ellipseIn: CGRect(x: x - 1.05, y: y - 1.05, width: 2.1, height: 2.1)), with: .color(colour)) }
    }

    private func flakes(_ context: GraphicsContext, _ points: [(CGFloat, CGFloat)]) {
        var path = Path()
        for (x, y) in points {
            for i in 0..<3 {
                let dx = sin(CGFloat(i) * .pi / 3) * 2.3, dy = cos(CGFloat(i) * .pi / 3) * 2.3
                path.move(to: CGPoint(x: x - dx, y: y - dy))
                path.addLine(to: CGPoint(x: x + dx, y: y + dy))
            }
        }
        stroke(context, path, 1.15)
    }

    private func bolt(_ context: GraphicsContext, _ x: CGFloat = 0) {
        var path = Path()
        path.addLines([CGPoint(x: 12.9 + x, y: 16.4), CGPoint(x: 10.4 + x, y: 19.9), CGPoint(x: 13.7 + x, y: 19.9), CGPoint(x: 11.7 + x, y: 23.2)])
        stroke(context, path)
    }

    private func draw(_ context: inout GraphicsContext) {
        let raised = Self.cloud(1.2, -3.4, 0.9)
        switch art {
        case .clear: stroke(context, isDay ? Self.sun(12, 12, 4.2, 7.4, 9.8) : Self.moon(11.4, 12.4, 7.6))
        case .few: before(context, isDay ? Self.sun(10.2, 10.2, 4, 7, 9.1, hidden: [0, 1, 2]) : Self.moon(10, 10.4, 6.8, -0.6), Self.cloud(9.4, 8.2, 0.6))
        case .partly: lit(context, high: false)
        case .overcast: before(context, Self.cloud(7.6, -1.4, 0.62), Self.cloud(0, 2.2, 0.92))
        case .fog:
            stroke(context, raised)
            var path = Path()
            path.move(to: CGPoint(x: 5.2, y: 18.4))
            path.addLine(to: CGPoint(x: 18.8, y: 18.4))
            path.move(to: CGPoint(x: 8, y: 22))
            path.addLine(to: CGPoint(x: 16, y: 22))
            stroke(context, path)
        case .drizzle:
            stroke(context, raised)
            dots(context, [(8.6, 18.6), (12.2, 18.6), (15.8, 18.6), (10.2, 21.8), (13.8, 21.8)])
        case .rain:
            stroke(context, raised)
            fall(context, [8.9, 12.7, 16.5], 18.2, 3.6)
        case .downpour:
            stroke(context, raised)
            fall(context, [7.6, 10.9, 14.2, 17.5], 17.9, 4.6)
        case .sleet:
            stroke(context, raised)
            fall(context, [8.4, 17.6], 18.2, 3.6)
            flakes(context, [(12.4, 20.4)])
        case .snow:
            stroke(context, raised)
            flakes(context, [(8.7, 20.4), (15.6, 20.4)])
        case .showers:
            lit(context, high: true)
            fall(context, [10.4, 14.2, 18], 18.2, 3.6)
        case .flurries:
            lit(context, high: true)
            flakes(context, [(10.6, 20.6), (17.2, 20.6)])
        case .thunder:
            stroke(context, raised)
            bolt(context)
        case .hail:
            stroke(context, raised)
            bolt(context, -2.4)
            dots(context, [(16, 18.8), (14.6, 22)])
        }
    }
}
