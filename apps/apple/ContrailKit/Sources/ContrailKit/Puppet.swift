#if DEBUG
import ContrailCore
import Foundation

/// Lets a test press the buttons: one numbered command a line, one answer a line. Only debug builds have it, and only when they
/// are started with `CONTRAIL_PUPPET`.
@MainActor
public final class Puppet {
    private let display: DisplayModel?
    private let sender: SenderModel?
    /// Commands that only the app itself can carry out, such as sharing a screen.
    public var more: [String: @MainActor (String) async throws -> Void] = [:]
    /// What stands in the way of what was to be shown last.
    public var trouble: (() -> ShareFailure?)?
    /// What only the app itself can measure.
    public var counts: [String: Double] = [:]
    /// How the sky of the display is doing.
    public var sky: (() -> [String: Any])?
    /// What its page has answered to a test.
    public var answer: String?

    public init(display: DisplayModel? = nil, sender: SenderModel? = nil) {
        self.display = display
        self.sender = sender
    }

    /// `7 play https://...`: the number comes back with the answer, because commands may overlap.
    public func obey(_ line: String) async -> String {
        let parts = line.split(separator: " ", maxSplits: 2).map(String.init)
        guard parts.count > 1, let number = Int(parts[0]) else { return "{}" }
        do {
            try await run(parts[1], parts.count > 2 ? parts[2] : "")
            return write(["to": number, "ok": true, "state": state()])
        } catch {
            return write(["to": number, "ok": false, "error": "\(error)", "state": state()])
        }
    }

    private struct Unable: Error {}

    private func run(_ word: String, _ rest: String) async throws {
        if let own = more[word] { return try await own(rest) }
        switch word {
        case "state": break
        case "memory": (counts["memory in MB"], counts["most memory in MB"]) = memoryInUse
        case "input": display?.input()
        case "allow", "deny":
            guard let display, let question = display.question else { throw Unable() }
            display.answer(question, allow: word == "allow")
        case "end": display?.endCast()
        case "open": await sender?.open(link: rest)
        case "code": await sender?.open(code: rest)
        case "leave": sender?.leave()
        case "number": try await link().answer(number: rest)
        case "play": try await link().play(address: rest)
        case "pause": try await link().setPaused(true)
        case "resume": try await link().setPaused(false)
        case "seek": try await link().seek(to: Int64(rest) ?? 0)
        case "volume": try await link().setVolume(level: Int(rest))
        case "stop": try await link().stop()
        case "reconnect": try link().reconnect()
        default: throw Unable()
        }
    }

    private func link() throws -> DisplayLink {
        guard let link = sender?.display else { throw Unable() }
        return link
    }

    private func state() -> [String: Any] {
        var state: [String: Any] = [:]
        if !counts.isEmpty { state["counts"] = counts }
        state["sky"] = sky?()
        state["trouble"] = trouble?().map { "\($0.reason) \($0.detail ?? "")" }
        if let display {
            state["name"] = display.name
            state["phase"] = display.phase.rawValue
            state["video"] = display.isVideoOn
            state["link"] = display.invitation.link
            state["code"] = display.invitation.code?.joined()
            state["question"] = display.question.map { ["name": $0.name, "number": $0.number ?? ""] }
            state["notice"] = display.notice
            state["volume"] = display.settings.volume
            state["cast"] = display.cast.map { ["by": $0.by, "state": "\($0.state)", "position": display.progress.position, "picture": display.isPicture] as [String: Any] }
        }
        if let sender {
            state["known"] = sender.known.map(\.name)
            state["nearby"] = sender.nearby.map { ["name": $0.name, "addresses": $0.addresses] as [String: Any] }
            state["finding"] = sender.isFinding
            state["failure"] = sender.failure?.reason.rawValue
            if let link = sender.display {
                state["display"] = link.name
                state["approval"] = "\(link.approval)"
                state["status"] = link.status.map { "\($0.state)" }
                state["ended"] = link.ended?.reason.rawValue
                state["mine"] = link.mine.map { "\($0.mode)" }
                state["owner"] = link.session?.ownerName
                state["position"] = link.position()
                state["volume"] = link.status.map { Int($0.volume.level) }
            }
        }
        return state
    }

    private func write(_ object: [String: Any]) -> String {
        let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        return data.map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }
}
#endif
