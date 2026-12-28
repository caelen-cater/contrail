import ContrailCore
import Foundation

/// One link of the core to one display, with its sockets and its clock.
@MainActor
public final class SenderEngine {
    public enum News {
        case event(SenderEvent)
        case save(StoredPairing)
        case forget(String)
    }

    public let clock: EngineClock
    public var heard: ((News) -> Void)?

    private let link: SenderLink
    private let wire: any Wire
    private let alarm = Alarm()
    private var isDraining = false
    private var hasFinished = false

    public init(
        identity: Data, profile: DeviceProfile, target: LinkTarget, wire: any Wire, clock: EngineClock = EngineClock()
    ) throws {
        self.clock = clock
        self.wire = wire
        link = try SenderLink(identity: identity, profile: profile, target: target, now: clock.now)
        wire.heard = { [weak self] event in self?.heard(event) }
    }

    public func start() { followUp() }

    /// Calls the core, and then does what it wants.
    @discardableResult
    public func run<T>(_ call: (SenderLink, Int64) throws -> T) rethrows -> T {
        defer { followUp() }
        return try call(link, clock.now)
    }

    public var phase: LinkPhase { link.phase() }

    /// Says goodbye. The last messages still go out.
    public func close() {
        run { link, now in link.disconnect(now: now) }
        finish()
    }

    private func heard(_ event: WireEvent) {
        run { link, now in
            switch event {
            case .opened(let socket): link.opened(now: now, socket: socket)
            case .binary(let socket, let data): link.binary(now: now, socket: socket, data: data)
            case .text(let socket, let text): link.text(now: now, socket: socket, text: text)
            case .closed(let socket, let code): link.closed(now: now, socket: socket, code: code)
            case .answered(let id, let answer): link.httpDone(now: now, id: id, response: answer)
            }
        }
    }

    private func followUp() {
        guard !isDraining else { return }
        isDraining = true
        while let output = link.poll() {
            switch output {
            case .open(let socket, let url): wire.open(socket, url: url)
            case .sendBinary(let socket, let data): wire.send(socket, .binary(data))
            case .sendText(let socket, let text): wire.send(socket, .text(text))
            case .close(let socket, let code): wire.close(socket, code: code)
            case .http(let request): wire.fetch(request)
            case .save(let pairing): heard?(.save(pairing))
            case .forget(let receiver): heard?(.forget(receiver))
            case .event(let event): heard?(.event(event))
            }
        }
        isDraining = false
        if let deadline = link.deadline() {
            alarm.set(after: max(0, deadline - clock.now)) { [weak self] in
                self?.run { link, now in link.tick(now: now) }
            }
        } else if link.phase() == .ended {
            finish()
        }
    }

    private func finish() {
        guard !hasFinished else { return }
        hasFinished = true
        alarm.cancel()
        wire.finish()
    }
}
