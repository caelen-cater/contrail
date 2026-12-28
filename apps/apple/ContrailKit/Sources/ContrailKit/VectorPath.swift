#if canImport(CoreGraphics)
import CoreGraphics
#endif
import Foundation

/// The path of an SVG drawing, as steps that every drawing library knows. It reads what our own icons are made of: straight
/// lines, both kinds of curve and arcs.
public enum VectorPath {
    public enum Step: Equatable, Sendable {
        case move(CGPoint), line(CGPoint), curve(CGPoint, CGPoint, CGPoint), close
    }

    public static func read(_ text: String) -> [Step] {
        var steps: [Step] = [], at = CGPoint.zero, start = CGPoint.zero, handle: CGPoint?, tokens = Tokens(text)
        var command: Character = "M"
        while let next = tokens.command(after: command) {
            command = next
            let isRelative = command.isLowercase
            func point() -> CGPoint {
                let x = tokens.number(), y = tokens.number()
                return isRelative ? CGPoint(x: at.x + x, y: at.y + y) : CGPoint(x: x, y: y)
            }
            var held: CGPoint?
            switch Character(command.uppercased()) {
            case "M":
                at = point()
                start = at
                steps.append(.move(at))
            case "L":
                at = point()
                steps.append(.line(at))
            case "H":
                let x = tokens.number()
                at.x = isRelative ? at.x + x : x
                steps.append(.line(at))
            case "V":
                let y = tokens.number()
                at.y = isRelative ? at.y + y : y
                steps.append(.line(at))
            case "C", "S":
                let one = command.uppercased() == "C" ? point() : handle.map { CGPoint(x: 2 * at.x - $0.x, y: 2 * at.y - $0.y) } ?? at
                let two = point(), end = point()
                steps.append(.curve(one, two, end))
                (at, held) = (end, two)
            case "Q":
                let middle = point(), end = point()
                func between(_ a: CGPoint, _ b: CGPoint) -> CGPoint { CGPoint(x: a.x + (b.x - a.x) * 2 / 3, y: a.y + (b.y - a.y) * 2 / 3) }
                steps.append(.curve(between(at, middle), between(end, middle), end))
                at = end
            case "A":
                let radius = CGSize(width: tokens.number(), height: tokens.number()), turn = tokens.number(), isLarge = tokens.flag(), isClockwise = tokens.flag()
                let end = point()
                steps += arc(from: at, to: end, radius, turn, isLarge: isLarge, isClockwise: isClockwise)
                at = end
            case "Z":
                steps.append(.close)
                at = start
            default: return steps
            }
            handle = held
        }
        return steps
    }

    /// An arc as curves of a quarter turn at most (SVG 2, appendix B.2.4).
    private static func arc(from a: CGPoint, to b: CGPoint, _ radius: CGSize, _ turn: Double, isLarge: Bool, isClockwise: Bool) -> [Step] {
        var rx = abs(radius.width), ry = abs(radius.height)
        guard a != b, rx > 0, ry > 0 else { return [.line(b)] }
        let c = cos(turn * .pi / 180), s = sin(turn * .pi / 180), dx = (a.x - b.x) / 2, dy = (a.y - b.y) / 2
        let x = c * dx + s * dy, y = c * dy - s * dx, over = x * x / (rx * rx) + y * y / (ry * ry)
        if over > 1 { (rx, ry) = (rx * over.squareRoot(), ry * over.squareRoot()) }
        let below = rx * rx * y * y + ry * ry * x * x, factor = max(0, (rx * rx * ry * ry - below) / below).squareRoot() * (isLarge == isClockwise ? -1 : 1)
        let mx = factor * rx * y / ry, my = -factor * ry * x / rx
        let middle = CGPoint(x: c * mx - s * my + (a.x + b.x) / 2, y: s * mx + c * my + (a.y + b.y) / 2)
        let first = atan2((y - my) / ry, (x - mx) / rx)
        var sweep = atan2((-y - my) / ry, (-x - mx) / rx) - first
        if isClockwise, sweep < 0 { sweep += 2 * .pi } else if !isClockwise, sweep > 0 { sweep -= 2 * .pi }
        let count = max(1, Int((abs(sweep) / (.pi / 2) - 1e-9).rounded(.up))), part = sweep / Double(count), reach = 4 / 3 * tan(part / 4)
        func place(_ u: Double, _ v: Double) -> CGPoint { CGPoint(x: middle.x + c * rx * u - s * ry * v, y: middle.y + s * rx * u + c * ry * v) }
        return (0..<count).map { i in
            let from = first + part * Double(i), to = from + part
            return .curve(
                place(cos(from) - reach * sin(from), sin(from) + reach * cos(from)), place(cos(to) + reach * sin(to), sin(to) - reach * cos(to)),
                i == count - 1 ? b : place(cos(to), sin(to))
            )
        }
    }

    private struct Tokens {
        private let text: [UInt8]
        private var at = 0
        init(_ text: String) { self.text = Array(text.utf8) }

        private mutating func skip() { while at < text.count, text[at] == 32 || text[at] == 44 || text[at] == 10 { at += 1 } }

        /// The next command. Numbers without one repeat the last, and after a move they are lines.
        mutating func command(after last: Character) -> Character? {
            skip()
            guard at < text.count else { return nil }
            let next = Character(UnicodeScalar(text[at]))
            if next.isLetter {
                at += 1
                return next
            }
            return last == "M" ? "L" : last == "m" ? "l" : last
        }

        /// The two flags of an arc may stand together without a space.
        mutating func flag() -> Bool {
            skip()
            defer { at += 1 }
            return at < text.count && text[at] == 49
        }

        mutating func number() -> Double {
            skip()
            let start = at
            var hasDot = false
            while at < text.count {
                let c = text[at]
                if c == 45 || c == 43 { if at != start { break } } else if c == 46 {
                    if hasDot { break }
                    hasDot = true
                } else if c < 48 || c > 57 { break }
                at += 1
            }
            return Double(String(decoding: text[start..<at], as: UTF8.self)) ?? 0
        }
    }
}
