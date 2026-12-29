import Foundation

/// A finished picture of the sky, drawn beforehand by the engine in `sky/`.
public struct SkyStill: Hashable, Sendable {
    public enum Side: String, Codable, Sendable { case rising, setting }
    public var file: String
    public var isAbove: Bool, kind: SkyKind
    /// How high the sun stands in it, in degrees.
    public var height: Double
    /// Whether the sun is on its way up or down there. A picture without a side is good for both.
    public var side: Side?
    /// For a display that stands upright.
    public var isTall = false

    public init(_ file: String, isAbove: Bool = false, kind: SkyKind, height: Double, side: Side? = nil, isTall: Bool = false) {
        self.file = file
        self.isAbove = isAbove
        self.kind = kind
        self.height = height
        self.side = side
        self.isTall = isTall
    }
}

/// The sky as finished pictures, for a device that cannot draw it, and for the first moment on one that can.
///
/// All pictures of one weather show the same clouds from the same place, with the sun at different heights: laid over each
/// other by their share they are one sky, whose light changes with the hours. This is `pictures.js` of the home screen of
/// the receiver for Linux, and a test holds it to that.
public struct SkyStills: Sendable {
    public var all: [SkyStill]
    public init(_ all: [SkyStill]) { self.all = all }

    /// The pictures of a display: `list.js` is a module of JavaScript for everyone else who shows them, and JSON after its first two words.
    public init(list: Data) throws {
        struct Row: Decodable { let file, view: String, weather: SkyKind, height: Double, side: SkyStill.Side?, shape: String? }
        guard let start = list.firstIndex(of: UInt8(ascii: "[")), let end = list.lastIndex(of: UInt8(ascii: "]")) else { throw CocoaError(.fileReadCorruptFile) }
        all = try JSONDecoder().decode([Row].self, from: Data(list[start...end])).map {
            SkyStill($0.file, isAbove: $0.view == "above", kind: $0.weather, height: $0.height, side: $0.side, isTall: $0.shape == "tall")
        }
    }

    /// The quiet skies of the page that sends (apps/web/skies), with the height of the sun in each. The one in the evening light
    /// does for the morning as well.
    public static let quiet = SkyStills([true, false].flatMap { isTall in
        [("dawn", -3.7, .rising), ("day", 27, nil), ("gold", 8.6, nil), ("dusk", -3.7, .setting), ("night", -30, nil)].map { (name: String, height: Double, side: SkyStill.Side?) in
            SkyStill("sky-\(name)-\(isTall ? "tall" : "wide").webp", kind: .fair, height: height, side: side, isTall: isTall)
        }
    })

    /// What stands in for a weather that has no pictures of its own.
    private static let instead: [SkyKind: SkyKind] = [.thunder: .rain, .rain: .overcast, .snow: .overcast, .fog: .overcast, .overcast: .fair, .clear: .fair]
    /// Degrees the sun goes round before and after its highest and its lowest place, in which morning turns into afternoon.
    private static let turn = 7.0

    /// Which pictures make the sky of a moment, and by which share. The shares add up to one.
    public func mixture(_ moment: SkyMoment, isTall: Bool = false) -> [(still: SkyStill, share: Double)] {
        func some(_ of: [SkyStill], _ fits: (SkyStill) -> Bool) -> [SkyStill] {
            let found = of.filter(fits)
            return found.isEmpty ? of : found
        }
        let here = some(some(all) { $0.isTall == isTall }) { $0.isAbove == moment.isAbove }
        var kind: SkyKind? = moment.kind
        while let wanted = kind, !here.contains(where: { $0.kind == wanted }) { kind = Self.instead[wanted] }
        let good = here.filter { kind == nil || $0.kind == kind }, past = moment.sun.past, height = moment.sun.height

        let setting = abs(past) < 90 ? smooth(-Self.turn, Self.turn, past) : 1 - smooth(180 - Self.turn, 180 + Self.turn, modulo(past, 360))
        var shares: [(still: SkyStill, share: Double)] = []
        for (side, share) in [(SkyStill.Side.rising, 1 - setting), (.setting, setting)] where share > 0 {
            let row = good.filter { $0.side == nil || $0.side == side }.sorted { $0.height < $1.height }
            if row.isEmpty { continue }
            let at = row.firstIndex { $0.height > height } ?? row.count, under = row[max(0, at - 1)], over = row[min(row.count - 1, at)]
            let t = under == over ? 0 : smooth(0.33, 0.67, (height - under.height) / (over.height - under.height))
            for (still, part) in [(under, 1 - t), (over, t)] where part * share > 0.004 {
                if let i = shares.firstIndex(where: { $0.still == still }) { shares[i].share += part * share } else { shares.append((still, part * share)) }
            }
        }
        let sum = shares.reduce(0) { $0 + $1.share }
        return shares.map { ($0.still, $0.share / sum) }
    }
}

/// Where a picture lies on a display that it fills. What does not fit is cut off: the foot of the picture is kept, and
/// across an upright display the place where the low sun stands.
public struct Crop: Equatable, Sendable {
    public var left, top, width, height: Double

    public init(width: Double, height: Double, pictureWidth: Double, pictureHeight: Double) {
        let by = max(width / pictureWidth, height / pictureHeight)
        // A picture that fits exactly must not end a hair before the edge, because of a rounding.
        (self.width, self.height) = (max(width, pictureWidth * by), max(height, pictureHeight * by))
        let middle = mix(0.42, 0.5, smooth(0.8, 1.6, width / height))
        left = min(0, max(width - self.width, width / 2 - self.width * middle))
        top = height - self.height
    }
}
