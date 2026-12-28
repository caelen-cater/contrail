import ContrailCore
import Foundation

/// The core's receiver with its sockets, its clock and its store. What is left over are events for the screen and the
/// player.
@MainActor
public final class ReceiverEngine {
    public let clock: EngineClock
    public var heard: ((ReceiverEvent) -> Void)?

    private let receiver: Receiver
    private let wire: any Wire
    private let store: (Data) -> Void
    private let alarm = Alarm()
    private var isDraining = false
    /// The date and the clock as they were, to notice when somebody sets the date.
    private var lastLook: (now: Int64, date: Int64)

    public init(
        identity: Data, profile: DeviceProfile, settings: ReceiverSettings, state: Data?,
        wire: any Wire, clock: EngineClock = EngineClock(), store: @escaping (Data) -> Void
    ) throws {
        self.clock = clock
        self.wire = wire
        self.store = store
        let now = clock.now
        lastLook = (now, wallClock)
        receiver = try Receiver(
            identity: identity, profile: profile, settings: settings, state: state, now: now, wallClock: wallClock
        )
        wire.heard = { [weak self] event in self?.heard(event) }
    }

    public func start() { followUp() }

    /// Calls the core, and then does what it wants.
    @discardableResult
    public func run<T>(_ call: (Receiver, Int64) throws -> T) rethrows -> T {
        defer { followUp() }
        return try call(receiver, clock.now)
    }

    /// Only looks something up.
    public func read<T>(_ look: (Receiver) -> T) -> T { look(receiver) }

    /// A sender on the same network has connected to our own port. The wire that has its socket gets the name for it.
    public func acceptDirect() -> Int64 {
        run { receiver, now in receiver.acceptDirect(now: now) }
    }

    public func shutDown() {
        run { receiver, now in receiver.shutDown(now: now) }
        alarm.cancel()
        wire.finish()
    }

    public func heard(_ event: WireEvent) {
        run { receiver, now in
            switch event {
            case .opened(let socket): receiver.opened(now: now, socket: socket)
            case .binary(let socket, let data): receiver.binary(now: now, socket: socket, data: data)
            case .text(let socket, let text): receiver.text(now: now, socket: socket, text: text)
            case .closed(let socket, let code): receiver.closed(now: now, socket: socket, code: code)
            case .answered(let id, let answer): receiver.httpDone(now: now, id: id, response: answer)
            }
        }
    }

    private func followUp() {
        // An event can make somebody call the core again. What that call wants comes after what is waiting already.
        guard !isDraining else { return }
        isDraining = true
        while let output = receiver.poll() {
            switch output {
            case .open(let socket, let url): wire.open(socket, url: url)
            case .sendBinary(let socket, let data): wire.send(socket, .binary(data))
            case .sendText(let socket, let text): wire.send(socket, .text(text))
            case .close(let socket, let code): wire.close(socket, code: code)
            case .http(let request): wire.fetch(request)
            case .store(let state): store(state)
            case .event(let event): heard?(event)
            }
        }
        isDraining = false
        guard let deadline = receiver.deadline() else { return alarm.cancel() }
        alarm.set(after: max(0, deadline - clock.now)) { [weak self] in self?.tick() }
    }

    private func tick() {
        run { receiver, now in
            let date = wallClock, ahead = date - lastLook.date - (now - lastLook.now)
            lastLook = (now, date)
            if abs(ahead) > 60_000 { receiver.setWallClock(now: now, wallClock: date) }
            receiver.tick(now: now)
        }
    }
}
