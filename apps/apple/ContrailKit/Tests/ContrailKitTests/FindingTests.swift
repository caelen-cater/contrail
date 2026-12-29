import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

/// Whose code is it? The network is asked, the site is asked, and when the two name more than one display, the person.
@MainActor
@Suite(.serialized) struct FindingTests {
    private static let other = "aaaaaaaaaaaaaaaaaaaa"

    /// The code on the display of a room, and the device that it is.
    private func code(_ room: Room) async throws -> (whole: String, half: String, id: String) {
        try await until("the code") { room.display.invitation.code != nil && room.display.invitation.link != nil }
        let groups = room.display.invitation.code!
        return (groups.joined(separator: " "), groups[0], try readLink(link: room.display.invitation.link!).receiver)
    }

    private func answer(_ id: String) -> HttpResponse { HttpResponse(status: 200, retryAfter: nil, body: Data(#"{"deviceId":"\#(id)"}"#.utf8)) }

    @Test func onlyAPersonCanTellTwoDisplaysApart() async throws {
        let room = Room(), sharing = Sharing(room.sender("Ana")), code = try await code(room)
        sharing.sender.found([room.announcement(code.id, half: code.half), room.announcement(Self.other, name: "Hall", half: code.half)])
        await sharing.reach { await $0.open(code: code.whole) }
        guard case .which(let displays) = sharing.view(device: "Mac").scene else { Issue.record("nobody was asked"); return }
        #expect(displays.map(\.name) == ["Hall", "Kitchen TV"])
        #expect(room.display.question == nil, "the code has not been tried on either")
        await sharing.reach { await $0.open(oneOf: code.id) }
        try await until("the question") { room.display.question?.name == "Ana" }
        #expect(sharing.sender.several.isEmpty)
    }

    @Test func theSiteMayKnowAnotherOne() async throws {
        let room = Room(), sender = room.sender("Ana", ask: { _ in answer(Self.other) }), code = try await code(room)
        sender.found([room.announcement(code.id, half: code.half)])
        await sender.open(code: code.whole)
        #expect(sender.several.map(\.name) == ["Kitchen TV", "Another display"] && sender.display == nil)
        sender.leave()
        #expect(sender.several.isEmpty)
    }

    @Test func oneThatBothNameIsOne() async throws {
        let room = Room(), code = try await code(room), sender = room.sender("Ana", ask: { _ in answer(code.id) })
        sender.found([room.announcement(code.id, half: code.half)])
        await sender.open(code: code.whole)
        #expect(sender.several.isEmpty && sender.display?.id == code.id)
    }

    /// At home without the internet, a site that says nothing must not be in the way of a display that is there.
    @Test func nobodyWaitsLongForASiteThatIsSilent() async throws {
        let room = Room(), code = try await code(room), sender = room.sender("Ana", ask: { _ in
            try? await Task.sleep(for: .seconds(20))
            return nil
        })
        sender.found([room.announcement(code.id, half: code.half)])
        let began = Date()
        await sender.open(code: code.whole)
        #expect(sender.display?.id == code.id && Date().timeIntervalSince(began) < 6)
    }

    @Test func aDisplayThatNobodyKnows() async throws {
        let sender = Room().sender("Ana", ask: { _ in HttpResponse(status: 404, retryAfter: nil, body: Data()) })
        await sender.open(code: "K74M9X")
        #expect(sender.failure?.reason == .codeUnknown)
        // The app cannot see what is on this network. That may be all there is to it, and it is what can be put right.
        sender.isNetworkBlocked = true
        let sharing = Sharing(sender)
        #expect(sharing.view(device: "iPhone").scene == .trouble(ShareFailure(.networkBlocked, detail: "codeUnknown")))
        #expect(Words.explain(sender.why(sender.failure!), display: nil, device: "iPhone").remedy == .openSettings)
        #expect(Words.explain(sender.why(sender.failure!), display: nil, device: "Mac").body.contains("System Settings"))
        #expect(sender.why(ShareFailure(.noPath)).reason == .networkBlocked && sender.why(ShareFailure(.declined)).reason == .declined)
    }

    /// Its own network is the only way to a display without a site, so nobody is told to check the internet.
    @Test func aDisplayWithoutASiteIsElsewhere() async throws {
        let room = Room(), sender = room.sender("Ana"), code = try await code(room)
        let gone = SenderModel(
            profile: DeviceProfile(name: "Ana", kind: .phone, app: "test/1", capabilities: Capabilities(modes: [.url])),
            vault: MemoryVault(), drawer: Drawer(nil), ask: { _ in nil }
        ) { NoWire() }
        sender.found([room.announcement(code.id, half: code.half)])
        gone.found([room.announcement(code.id, half: code.half)])
        await gone.open(code: code.whole)
        #expect(gone.failure?.reason == .sameNetworkOnly)

        // Nor when it is one from before and nobody on this network has announced it.
        sender.found([room.announcement(code.id, half: code.half)])
        await sender.open(code: code.whole)
        try await until("the question") { room.display.question != nil }
        room.display.answer(room.display.question!, allow: true)
        try await sender.display?.untilReady()
        sender.found([])
        await sender.open(sender.known[0])
        #expect(sender.failure?.reason == .sameNetworkOnly)

        Task {
            try await Task.sleep(for: .milliseconds(500))
            sender.found([room.announcement(code.id)])
        }
        await sender.open(sender.known[0])
        #expect(sender.display?.id == code.id, "the network took a moment to name it")
    }
}

/// Every socket is refused.
@MainActor private final class NoWire: Wire {
    var heard: (@MainActor (WireEvent) -> Void)?
    func open(_ socket: Int64, url: String) { Task { @MainActor in self.heard?(.closed(socket, nil)) } }
    func send(_ socket: Int64, _ message: WireMessage) {}
    func close(_ socket: Int64, code: Int32) {}
    func fetch(_ request: HttpRequest) { Task { @MainActor in self.heard?(.answered(request.id, nil)) } }
    func finish() {}
}
