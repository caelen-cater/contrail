import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

/// A network that is down: every attempt fails at once.
@MainActor private final class DeadWire: Wire {
    var heard: (@MainActor (WireEvent) -> Void)?
    private(set) var attempts = 0
    func open(_ socket: Int64, url: String) {
        attempts += 1
        Task { @MainActor in self.heard?(.closed(socket, nil)) }
    }
    func send(_ socket: Int64, _ message: WireMessage) {}
    func close(_ socket: Int64, code: Int32) {}
    func fetch(_ request: HttpRequest) { heard?(.answered(request.id, nil)) }
    func finish() {}
}

@MainActor
@Suite struct NetworkTests {
    /// Each pause is about twice as long as the one before. Nobody who has just opened the lid waits for the rest of one.
    @Test func aDisplayThatWakesUpTriesAtOnce() async throws {
        let wire = DeadWire()
        let display = DisplayModel(
            profile: DeviceProfile(name: "TV", kind: .tv, app: "test/1", capabilities: Capabilities(modes: [.url])),
            player: FakePlayer(), vault: MemoryVault(), drawer: Drawer(nil)
        ) { wire }
        display.listens(at: ["10.0.0.7:27272"])
        display.start()
        try await until("four attempts", seconds: 15) { wire.attempts == 4 }
        // The fifth comes in two seconds at the earliest.
        try await Task.sleep(for: .milliseconds(100))
        #expect(wire.attempts == 4)
        display.listens(at: ["10.0.0.7:27272"])
        display.hurry()
        try await until("the next attempt", seconds: 0.5) { wire.attempts == 5 }
        display.stop()
    }
}
