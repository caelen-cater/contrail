import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum DegreeUnit: String, Codable, Sendable { case celsius = "C", fahrenheit = "F" }

/// Where a display is, once its owner has said. Two decimals are a kilometre, which is a town and not a house.
public struct Place: Codable, Equatable, Hashable, Sendable {
    /// Empty when the owner gave only numbers.
    public var name: String
    public var lat: Double
    public var lon: Double
    /// Two letters.
    public var country: String?

    public init?(name: String, lat: Double, lon: Double, country: String? = nil) {
        guard lat.isFinite, lon.isFinite, abs(lat) <= 90, abs(lon) <= 360 else { return nil }
        self.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        self.lat = (lat * 100).rounded() / 100
        self.lon = (lon * 100).rounded() / 100
        self.country = country?.uppercased()
    }

    /// `41.88, -87.63`: a place by its numbers, which needs no looking up.
    public init?(numbers text: String) {
        let parts = text.split { $0 == "," || $0 == ";" || $0.isWhitespace }.map { Double($0) }
        guard parts.count == 2, let lat = parts[0], let lon = parts[1] else { return nil }
        self.init(name: "", lat: lat, lon: lon)
    }

    /// The unit that people there read.
    public var unit: DegreeUnit {
        ["US", "LR", "MM", "BS", "BZ", "KY", "PW", "FM", "MH"].contains(country ?? "") ? .fahrenheit : .celsius
    }
}

/// The weather of one moment at the place of the display.
public struct WeatherReport: Equatable, Sendable {
    /// What only the sky of the home screen wants to know. Any of it may be missing.
    public struct Sky: Equatable, Sendable {
        /// Per cent of the sky that is covered up to 3 km, up to 8 km and above.
        public var low, mid, high: Double?
        /// How far one sees, and how deep snow lies, in metres.
        public var sight, depth: Double?
        public init(low: Double? = nil, mid: Double? = nil, high: Double? = nil, sight: Double? = nil, depth: Double? = nil) {
            (self.low, self.mid, self.high, self.sight, self.depth) = (low, mid, high, sight, depth)
        }
    }
    /// The WMO weather code.
    public var code: Int
    public var isDay: Bool
    public var temperature: Double
    public var high: Double?
    public var low: Double?
    /// Per cent of the sky.
    public var cloud: Double
    /// km/h
    public var windSpeed: Double
    /// Degrees, 270 for a wind from the west.
    public var windFrom: Double
    public var sky: Sky
    /// When it was measured.
    public var at: Date?

    public init(
        code: Int, isDay: Bool, temperature: Double, high: Double? = nil, low: Double? = nil, cloud: Double = 50,
        windSpeed: Double = 12, windFrom: Double = 250, sky: Sky = Sky(), at: Date? = nil
    ) {
        self.code = code
        self.isDay = isDay
        self.temperature = temperature
        self.high = high
        self.low = low
        self.cloud = cloud
        self.windSpeed = windSpeed
        self.windFrom = windFrom
        self.sky = sky
        self.at = at
    }

    /// Reads an answer of Open-Meteo. One without the weather of this moment is none.
    init?(answer: Data) {
        struct Answer: Decodable {
            struct Current: Decodable {
                let temperature_2m: Double, weather_code: Int, is_day: Int, cloud_cover: Double
                let wind_speed_10m: Double, wind_direction_10m: Double
                let cloud_cover_low, cloud_cover_mid, cloud_cover_high, visibility, snow_depth: Double?, time: Double?
            }
            struct Daily: Decodable { let temperature_2m_max: [Double?]?, temperature_2m_min: [Double?]? }
            let current: Current
            let daily: Daily?
        }
        guard let read = try? JSONDecoder().decode(Answer.self, from: answer), (0..<100).contains(read.current.weather_code)
        else { return nil }
        self.init(
            code: read.current.weather_code, isDay: read.current.is_day != 0, temperature: read.current.temperature_2m,
            high: read.daily?.temperature_2m_max?.first ?? nil, low: read.daily?.temperature_2m_min?.first ?? nil,
            cloud: min(100, max(0, read.current.cloud_cover)), windSpeed: max(0, read.current.wind_speed_10m),
            windFrom: read.current.wind_direction_10m,
            sky: Sky(
                low: read.current.cloud_cover_low, mid: read.current.cloud_cover_mid, high: read.current.cloud_cover_high, sight: read.current.visibility,
                depth: read.current.snow_depth
            ),
            at: read.current.time.map(Date.init(timeIntervalSince1970:))
        )
    }
}

/// Asks Open-Meteo about the weather where the display is: about every 15 minutes, with the place in two decimals and
/// the unit, and nothing else. Without a place it asks nothing, and neither while the weather is switched off.
@MainActor
public final class WeatherWatch {
    public private(set) var report: WeatherReport? {
        didSet { if report != oldValue { changed?() } }
    }
    public var changed: (() -> Void)?

    private let service: String
    private var subject: (place: Place, unit: DegreeUnit)?
    private var work: Task<Void, Never>?

    public init(service: String = "https://api.open-meteo.com/v1/forecast") {
        self.service = service
    }

    public func set(place: Place?, unit: DegreeUnit) {
        if let place, let subject, subject.place == place, subject.unit == unit { return }
        if place == nil, subject == nil { return }
        subject = place.map { ($0, unit) }
        report = nil
        look()
    }

    /// Asks again now, for a device that has slept or has just found a network.
    public func look() {
        work?.cancel()
        guard let subject else { return }
        work = Task { [weak self] in
            var failures = 0, last = ContinuousClock.now
            while !Task.isCancelled {
                guard let self else { return }
                let found = await self.ask(subject)
                if Task.isCancelled { return }
                let wait: Double
                if let found {
                    report = found
                    failures = 0
                    last = .now
                    // With up to three minutes more, so that the displays of the world do not ask together.
                    wait = 15 * 60 + .random(in: 0..<180)
                } else {
                    // Old weather is worse than none.
                    if last.duration(to: .now) > .seconds(2 * 3_600) { report = nil }
                    wait = min(30 * 60, 60 * pow(2, Double(failures))) * .random(in: 1..<1.1)
                    failures += 1
                }
                try? await Task.sleep(for: .seconds(wait))
            }
        }
    }

    private func ask(_ subject: (place: Place, unit: DegreeUnit)) async -> WeatherReport? {
        guard var url = URLComponents(string: service) else { return nil }
        url.queryItems = (url.queryItems ?? []) + [
            .init(name: "latitude", value: "\(subject.place.lat)"),
            .init(name: "longitude", value: "\(subject.place.lon)"),
            .init(name: "current", value: "temperature_2m,weather_code,is_day,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,snow_depth,wind_speed_10m,wind_direction_10m"),
            .init(name: "daily", value: "temperature_2m_max,temperature_2m_min"),
            .init(name: "timezone", value: "auto"),
            .init(name: "forecast_days", value: "1"),
            .init(name: "timeformat", value: "unixtime"),
            .init(name: "wind_speed_unit", value: "kmh"),
        ] + (subject.unit == .fahrenheit ? [.init(name: "temperature_unit", value: "fahrenheit")] : [])
        guard let url = url.url, let answer = await fetch(url) else { return nil }
        return WeatherReport(answer: answer)
    }
}

/// A town that matches what the owner typed.
public struct Town: Identifiable, Equatable, Sendable {
    public let place: Place
    /// `Illinois, United States`
    public let region: String
    public var id: String { "\(place.name)|\(region)|\(place.lat)|\(place.lon)" }

    /// The towns of this name, at most five. Nothing when the service does not answer.
    public static func named(
        _ name: String, lookup: String = "https://geocoding-api.open-meteo.com/v1/search"
    ) async -> [Town]? {
        let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        // The service answers nothing to a single letter.
        guard name.count >= 2, var url = URLComponents(string: lookup) else { return [] }
        url.queryItems = (url.queryItems ?? []) + [
            .init(name: "name", value: name), .init(name: "count", value: "5"), .init(name: "language", value: "en"),
            .init(name: "format", value: "json"),
        ]
        guard let url = url.url, let answer = await fetch(url) else { return nil }
        return read(answer)
    }

    static func read(_ answer: Data) -> [Town]? {
        struct Answer: Decodable {
            struct Result: Decodable {
                let name: String, latitude: Double, longitude: Double, country_code: String?, country: String?, admin1: String?
            }
            let results: [Result]?
        }
        // A name that matches nothing has no list at all.
        guard let read = try? JSONDecoder().decode(Answer.self, from: answer) else { return nil }
        return (read.results ?? []).prefix(5).compactMap { found in
            Place(name: found.name, lat: found.latitude, lon: found.longitude, country: found.country_code).map {
                Town(place: $0, region: [found.admin1, found.country].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
            }
        }
    }
}

private func fetch(_ url: URL) async -> Data? {
    let request = URLRequest(url: url, timeoutInterval: 8)
    guard let (data, response) = try? await URLSession.shared.data(for: request),
          (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
    return data
}
