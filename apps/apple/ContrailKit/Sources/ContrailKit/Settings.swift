import Foundation

/// What the owner of a display can choose.
public struct DisplaySettings: Codable, Equatable, Sendable {
    public enum Approval: String, Codable, CaseIterable, Sendable {
        /// The display asks about each new device.
        case ask
        /// Whoever has the code may share, as a guest.
        case open
        /// Only devices that it knows already.
        case known
    }

    public enum WeatherShown: String, Codable, CaseIterable, Sendable { case off, simple, detailed }
    /// Where the sky of the home screen is seen from.
    public enum View: String, Codable, CaseIterable, Sendable {
        case ground, above, turns

        public var title: String {
            switch self {
            case .ground: "From the ground"
            case .above: "Above the clouds"
            case .turns: "Take turns"
            }
        }
        public var words: String {
            switch self {
            case .ground: "A bay, under the weather there is."
            case .above: "As from the window of an aircraft."
            case .turns: "Each for half an hour."
            }
        }
    }
    public enum CardShape: String, Codable, CaseIterable, Sendable { case tall, wide }
    public enum Unit: String, Codable, CaseIterable, Sendable { case automatic, celsius, fahrenheit }

    /// What people see when they choose a display. Empty: the name of the device.
    public var name = ""
    /// Where people type the code. Empty: nowhere, and only devices on the same network can share.
    public var site = DisplaySettings.usualSite
    public var approval = Approval.ask
    /// Whether the code changes after every cast and every hour.
    public var changesCode = true
    /// Whether a device that was let in may come back without asking.
    public var remembers = true
    public var place: Place?
    public var unit = Unit.automatic
    public var showsName = true
    public var showsClock = true
    public var showsDate = false
    public var weather = WeatherShown.simple
    public var view = View.turns
    public var card = CardShape.tall
    public var volume = 100

    public static let usualSite = "contrail.sh"

    public init() {}

    public init(from decoder: any Decoder) throws {
        // Settings from another version of the app may lack some of these.
        self.init()
        let box = try decoder.container(keyedBy: CodingKeys.self)
        func read<T: Decodable>(_ key: CodingKeys, _ into: inout T) { if let value = try? box.decode(T.self, forKey: key) { into = value } }
        read(.name, &name); read(.site, &site); read(.approval, &approval); read(.changesCode, &changesCode)
        read(.remembers, &remembers); read(.unit, &unit); read(.showsName, &showsName); read(.showsClock, &showsClock)
        read(.showsDate, &showsDate); read(.weather, &weather); read(.view, &view); read(.card, &card); read(.volume, &volume)
        place = try? box.decodeIfPresent(Place.self, forKey: .place)
    }

    public var degreeUnit: DegreeUnit {
        switch unit {
        case .automatic: place?.unit ?? .celsius
        case .celsius: .celsius
        case .fahrenheit: .fahrenheit
        }
    }
}

/// Settings and other small things that are no secret.
@MainActor
public final class Drawer {
    private let defaults: UserDefaults?
    private var memory: [String: Data] = [:]

    /// `nil` keeps everything in memory, for tests.
    public init(_ defaults: UserDefaults? = .standard) { self.defaults = defaults }

    public func get<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
        (defaults?.data(forKey: key) ?? memory[key]).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }

    public func set(_ value: some Encodable, _ key: String) {
        let data = try? JSONEncoder().encode(value)
        if let defaults { defaults.set(data, forKey: key) } else { memory[key] = data }
    }
}
