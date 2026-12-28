import Foundation

/// Milliseconds for the core, from a clock that also runs while the device sleeps.
public struct EngineClock: Sendable {
    private let start = ContinuousClock.now

    public init() {}

    public var now: Int64 {
        let time = start.duration(to: .now).components
        return time.seconds * 1_000 + time.attoseconds / 1_000_000_000_000_000
    }

    /// The date of a moment on this clock.
    public func date(of moment: Int64) -> Date {
        Date(timeIntervalSinceNow: Double(moment - now) / 1_000)
    }
}

/// The date in the form that the core stores.
var wallClock: Int64 { Int64(Date().timeIntervalSince1970 * 1_000) }

/// Runs one piece of work at a time, some time from now.
@MainActor
final class Alarm {
    private var task: Task<Void, Never>?

    func set(after milliseconds: Int64, _ work: @escaping @MainActor () -> Void) {
        task?.cancel()
        task = Task { @MainActor in
            if milliseconds > 0 { try? await Task.sleep(for: .milliseconds(milliseconds)) }
            guard !Task.isCancelled else { return }
            work()
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
    }
}

/// Something that happens once, and that anybody may wait for before or after.
@MainActor
final class Signal {
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var isGiven = false

    func give() {
        isGiven = true
        for one in waiting { one.resume() }
        waiting = []
    }

    func wait() async {
        if !isGiven { await withCheckedContinuation { waiting.append($0) } }
    }
}
