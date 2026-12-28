import Foundation

/// A code as it is typed (PROTOCOL.md, section 8.3). The web sender reads one the same way (apps/web/src/code.ts).
///
/// A code is a public half of two characters or more and a secret half of exactly four, so `K74M9X` may be whole or may be
/// the start of `K74M9XQ`. A wrong guess costs the display one of the few that it allows, so a code goes out by itself only
/// when nothing could follow, and otherwise waits for the button.
public struct TypedCode: Equatable, Sendable {
    /// Characters that are never in a code, by what they are mistaken for.
    public enum Rejected: Sendable { case o, i, other }
    public enum Completeness: Sendable { case no, maybe, yes }

    /// The code so far, in its own alphabet and without gaps.
    public private(set) var characters = ""
    /// After how many characters the person put a gap.
    public private(set) var gap: Int?
    /// It came in one go, from the clipboard or a suggestion.
    public private(set) var isWhole = false

    private static let alphabet = Set("23456789ACDEFGHJKMNPQRTVWXY"), alike: [Character: Character] = ["B": "8", "S": "5", "Z": "2", "U": "V"]
    private static let secret = 4, shortest = 6, mostTyped = 16
    /// The longest code of a site with up to a quarter of a million displays, for sites that do not say.
    private static let usualLongest = 8

    public init() {}

    private static func isGap(_ character: Character) -> Bool {
        character.unicodeScalars.allSatisfy { $0.properties.isWhitespace || $0.properties.generalCategory == .dashPunctuation || $0 == "." || $0 == "_" }
    }

    /// Works out what is in the field after an edit, given what was in it before: the code, where the caret goes, and what
    /// was left out of it.
    public static func read(_ raw: String, caret: Int, before: TypedCode) -> (code: TypedCode, caret: Int, rejected: Rejected?) {
        var code = TypedCode(), beforeCaret = 0, rejected: Rejected?, gaps: [Int] = []
        let typed = Array(raw)
        for (at, character) in typed.enumerated() {
            if at < caret { beforeCaret = code.characters.count }
            // Letters and figures of full width, as a Japanese keyboard gives them, are the same characters.
            let upper = String(character).precomposedStringWithCompatibilityMapping.uppercased()
            let letter = upper.count == 1 ? alike[Character(upper)] ?? Character(upper) : "?"
            if isGap(character) {
                if gaps.last != code.characters.count { gaps.append(code.characters.count) }
            } else if letter == "0" || letter == "O" { rejected = .o }
            else if letter == "1" || letter == "I" || letter == "L" { rejected = .i }
            else if !alphabet.contains(letter) { rejected = .other }
            else if code.characters.count < mostTyped { code.characters.append(letter) }
            if at < caret { beforeCaret = code.characters.count }
        }
        let grown = code.characters.count - before.characters.count
        let justTyped = grown == 0 && caret > 0 && caret <= typed.count && isGap(typed[caret - 1]) ? beforeCaret : nil
        code.gap = typedGap(gaps, justTyped, before)
        code.isWhole = grown >= shortest - 1 && code.characters.count >= shortest
        // At the gap, typing goes on after it and backspace goes on before it.
        let split = code.shown.firstIndex(of: " ").map { code.shown.distance(from: code.shown.startIndex, to: $0) }
        let isErasing = raw.count < before.shown.count
        let isPast = split.map { beforeCaret > $0 || beforeCaret == $0 && !isErasing } ?? false
        return (code, beforeCaret + (isPast ? 1 : 0), rejected)
    }

    /// The field shows a gap by itself, which must not be taken for one that a person typed. An edit that adds a gap was one.
    /// Otherwise the gap that was there has moved along.
    private static func typedGap(_ gaps: [Int], _ justTyped: Int?, _ before: TypedCode) -> Int? {
        let shown = before.shown.contains(" ") ? 1 : 0
        let gap: Int? = if gaps.count > shown { before.gap ?? justTyped ?? gaps.first { $0 >= 2 } } else if before.gap != nil { gaps.first } else { nil }
        return gap.flatMap { $0 >= 2 && $0 <= usualLongest - secret ? $0 : nil }
    }

    /// Where the gap is: where the person put it, or where it would be if the code ended here.
    private var split: Int? {
        let count = characters.count
        if let gap, count - gap <= Self.secret { return gap }
        return count <= 2 ? nil : max(2, count - Self.secret)
    }

    /// The code in its groups, as the display shows it.
    public var groups: [String] {
        guard let split else { return characters.isEmpty ? [] : [characters] }
        return [String(characters.prefix(split)), String(characters.dropFirst(split))]
    }

    /// What the field shows.
    public var shown: String { groups.joined(separator: " ") }

    /// Whether anything can follow. With `maybe` it is a possible code, and could be the start of a longer one.
    /// - Parameter longest: the length of the longest code that the site gives out, if it says.
    public func isComplete(longest: Int?) -> Completeness {
        let count = characters.count
        if count < Self.shortest { return .no }
        // The display shows the gap. Whoever typed it and then four more characters is at the end.
        if let gap, count - gap == Self.secret { return .yes }
        if isWhole, count <= Self.usualLongest { return .yes }
        return count == longest ?? Self.usualLongest ? .yes : .maybe
    }
}
