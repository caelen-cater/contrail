import Foundation

/// What was scanned, pasted, typed or shared from another app.
public enum Address {
    /// The link of a display somewhere in a text. The core checks the rest of it.
    public static func link(in text: String) -> String? {
        let found = text.firstMatch(of: /(?i)(?:https?|contrail):\/\/\S*?\/?c\/[a-z2-7]{20}\b[^\s<>"]*/)
        return found.map { String($0.output) }
    }

    /// What a person typed as an address, made whole, or nothing when a display could not open it: `example.org/film.mp4`
    /// means `https://example.org/film.mp4`.
    public static func media(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasScheme = trimmed.prefixMatch(of: /(?i)[a-z][a-z0-9+.\-]*:/) != nil && trimmed.prefixMatch(of: /[^\/]+:\d/) == nil
        let whole = hasScheme ? trimmed : "https://\(trimmed)"
        guard whole.utf8.count <= 8_192, let url = URL(string: whole), ["http", "https"].contains(url.scheme?.lowercased()),
              let host = url.host(percentEncoded: false), host.contains(".") || host.contains(":") || host == "localhost" else { return nil }
        return url.absoluteString
    }

    /// A title from the last part of an address: `Big%20Buck_Bunny.mp4` gives `Big Buck Bunny`.
    public static func title(_ address: String) -> String {
        guard let url = URL(string: address) else { return address }
        let name = withoutEnding(url.lastPathComponent == "/" ? "" : url.lastPathComponent).replacing(/[_+]+/, with: " ").trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? url.host() ?? address : name
    }

    /// `Harbour.mp4` gives `Harbour`.
    public static func withoutEnding(_ name: String) -> String {
        guard let ending = name.firstMatch(of: /(?i)\.[a-z0-9]{2,5}$/), ending.range.lowerBound != name.startIndex else { return name }
        return String(name[..<ending.range.lowerBound])
    }
}
