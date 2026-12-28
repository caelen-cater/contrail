import Foundation

/// What is in the apps that others made.
public struct Licences: Identifiable, Sendable {
    public let name: String, terms: String, source: String
    public var id: String { name }

    public static let all = [
        Licences(name: "Contrail", terms: "Apache License 2.0", source: "https://github.com/caelen-cater/contrail"),
        Licences(name: "WebRTC", terms: "BSD, with a grant of patents", source: "https://webrtc.org"),
        Licences(name: "LiveKit WebRTC", terms: "MIT and Apache License 2.0", source: "https://github.com/livekit/webrtc-xcframework"),
        Licences(name: "UniFFI", terms: "Mozilla Public License 2.0", source: "https://github.com/mozilla/uniffi-rs"),
        Licences(name: "Mona Sans", terms: "SIL Open Font License 1.1", source: "https://github.com/github/mona-sans"),
        Licences(name: "Map of the Moon", terms: "NASA, public domain", source: "https://lunar.gsfc.nasa.gov"),
        Licences(name: "Weather", terms: "Open-Meteo.com, CC BY 4.0", source: "https://open-meteo.com"),
    ]
}

extension Licences {
    /// Their full texts.
    public static let text: String = Bundle.module.url(forResource: "Licences", withExtension: "txt").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""

    /// The same in pieces that fit on a screen.
    public static let parts: [String] = {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        return stride(from: 0, to: lines.count, by: 20).map { lines[$0..<min($0 + 20, lines.count)].joined(separator: "\n") }
    }()
}
