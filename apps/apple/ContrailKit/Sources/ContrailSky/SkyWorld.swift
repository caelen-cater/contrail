import Foundation

/// Where the sky is seen from.
public enum Outlook: String, Codable, CaseIterable, Sendable {
    /// From a hill over a bay, under the weather there is.
    case ground
    /// As from the window of an aircraft.
    case above
    /// Each for half an hour.
    case turns
}

/// What a display knows about the sky outside. The moment of it comes from the clock.
public struct SkyWorld: Equatable, Sendable {
    public struct Weather: Equatable, Sendable {
        /// The WMO weather code.
        public var code: Int
        /// Per cent of the sky that is covered.
        public var cloud: Double
        /// km/h, and degrees: 270 for a wind from the west.
        public var windSpeed, windFrom: Double
        public var celsius: Double?
        /// Per cent of the sky that is covered up to 3 km, up to 8 km and above.
        public var low, mid, high: Double?
        /// How far one sees, and how deep snow lies, in metres.
        public var sight, depth: Double?
        /// When it was measured.
        public var at: Date?

        public init(
            code: Int, cloud: Double, windSpeed: Double = 12, windFrom: Double = 250, celsius: Double? = nil, low: Double? = nil, mid: Double? = nil,
            high: Double? = nil, sight: Double? = nil, depth: Double? = nil, at: Date? = nil
        ) {
            self.code = code
            self.cloud = cloud
            self.windSpeed = windSpeed
            self.windFrom = windFrom
            self.celsius = celsius
            (self.low, self.mid, self.high) = (low, mid, high)
            (self.sight, self.depth) = (sight, depth)
            self.at = at
        }

        /// Some small clouds near the horizon and next to nothing over them, because words stand there. The page that sends
        /// has the same (apps/web/src/ui/sky.ts), and so do its finished skies.
        public static let quiet = Weather(code: 1, cloud: 20, windSpeed: 14, windFrom: 240, celsius: 16, low: 16, mid: 0, high: 5)
    }

    /// Where the display is, once its owner has said.
    public var place: SIMD2<Double>?
    public var weather: Weather?
    public var outlook: Outlook
    /// Forces the time of day for pictures, such as 19.5: an hour of a model day, with the sun up from 6.1 to 18.9.
    public var hour: Double?
    public var zone: TimeZone

    /// - Parameter place: latitude and longitude.
    public init(place: SIMD2<Double>? = nil, weather: Weather? = nil, outlook: Outlook = .turns, hour: Double? = nil, zone: TimeZone = .current) {
        self.place = place
        self.weather = weather
        self.outlook = outlook
        self.hour = hour
        self.zone = zone
    }

    /// Where the sun is worked out for, latitude and longitude: what the owner has said, or what the time zone says.
    public func place(at date: Date) -> SIMD2<Double> {
        if let place { return place }
        let (lat, lon) = Zones.place(of: zone, at: date)
        return SIMD2(lat, lon)
    }

    public func moment(at date: Date) -> SkyMoment {
        let place = place(at: date), sun = hour.map { Self.model($0, isSouth: place.x < 0) } ?? Sun(at: date, lat: place.x, lon: place.y)
        let isAbove = outlook == .above || outlook == .turns && Int((date.timeIntervalSince1970 / 1_800).rounded(.down)) % 2 != 0
        return SkyMoment(isAbove: isAbove, kind: SkyKind(weather), sun: sun)
    }

    /// An hour of the model day: a real day at a real place, on which the sun is 64 degrees high at half past twelve.
    static func model(_ hour: Double, isSouth: Bool) -> Sun {
        // Noon in Greenwich on the 11th of April 2025, and on the 14th of October.
        let lat = isSouth ? -34.0 : 34.0, noon = isSouth ? 1_760_443_200.0 : 1_744_372_800.0
        let late = Sun(at: Date(timeIntervalSince1970: noon), lat: lat, lon: 0).past / 15
        return Sun(at: Date(timeIntervalSince1970: noon + (hour - 12.5 - late) * 3_600), lat: lat, lon: 0)
    }
}

/// The kinds of weather that there are pictures of.
public enum SkyKind: String, Codable, CaseIterable, Sendable {
    case clear, fair, overcast, fog, rain, snow, thunder

    /// Fair weather where nobody has said what it is like.
    public init(_ weather: SkyWorld.Weather?) {
        guard let weather else {
            self = .fair
            return
        }
        switch weather.code {
        case 95...: self = .thunder
        case 71...77, 85, 86: self = .snow
        case 51...: self = .rain
        case 45, 48: self = .fog
        default: self = weather.cloud > 84 ? .overcast : weather.cloud < 12 ? .clear : .fair
        }
    }
}

/// The sky of a moment, as far as finished pictures know it.
public struct SkyMoment: Equatable, Sendable {
    public var isAbove: Bool, kind: SkyKind, sun: Sun
    public init(isAbove: Bool, kind: SkyKind, sun: Sun) {
        self.isAbove = isAbove
        self.kind = kind
        self.sun = sun
    }
}
