import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

/// The extension that sends the screen of an iPhone is a process of its own, and the system can start it without the app.
@MainActor
@Suite(.serialized) struct LoanTests {
    private func letIn(_ room: Room, _ sender: SenderModel, remember: Bool = true) async throws -> DisplayLink {
        try await until("the code") { room.display.invitation.link != nil }
        await sender.open(link: room.display.invitation.link!)
        try await until("the question") { room.display.question?.name == sender.name }
        room.display.answer(room.display.question!, allow: true, remember: remember)
        let link = try #require(sender.display)
        try await link.untilReady()
        sender.found([room.announcement(link.id)])
        return link
    }

    private func film(_ link: DisplayLink, on room: Room) async throws {
        try await link.play(address: "https://example.org/film.mp4")
        try await until("everybody to see it") { room.display.cast?.by != nil }
    }

    @Test func nothingIsLeftOfAVisit() async throws {
        let room = Room(), vault = MemoryVault(), app = room.sender("Ana’s iPhone", vault: vault)
        _ = try await letIn(room, app, remember: false)
        #expect(app.known.isEmpty && app.lend() && vault.read("lent") != nil)
        app.leave()
        #expect(vault.read("lent") == nil, "a guest holds no keys once the visit is over")
        let later = room.sender("Ana’s iPhone", vault: vault)
        await later.openLent()
        #expect(later.display == nil && later.failure?.reason == .noDisplay)
    }

    @Test func aDisplayThatIsForgottenIsNotLentAnyMore() async throws {
        let room = Room(), vault = MemoryVault(), app = room.sender("Ana’s iPhone", vault: vault)
        _ = try await letIn(room, app)
        #expect(app.lend())
        app.forget(app.known[0])
        #expect(vault.read("lent") == nil)
    }

    @Test func aLoanIsGoodForOneStart() async throws {
        let room = Room(), vault = MemoryVault(), app = room.sender("Ana’s iPhone", vault: vault)
        _ = try await letIn(room, app)
        app.lend()
        let one = room.sender("Ana’s iPhone", vault: vault), other = room.sender("Ana’s iPhone", vault: vault)
        await one.openLent()
        #expect(one.display != nil)
        await other.openLent()
        #expect(other.failure?.reason == .noDisplay)
    }

    @Test func anOldLoanIsNotUsed() async throws {
        let room = Room(), vault = MemoryVault(), app = room.sender("Ana’s iPhone", vault: vault)
        _ = try await letIn(room, app)
        app.lend()
        var loan = try #require(JSONSerialization.jsonObject(with: vault.read("lent")!) as? [String: Any])
        loan["at"] = (loan["at"] as! Double) - SenderModel.loanLasts - 1
        vault.write(try JSONSerialization.data(withJSONObject: loan), "lent")
        let later = room.sender("Ana’s iPhone", vault: vault)
        await later.openLent()
        #expect(later.failure?.reason == .noDisplay && vault.read("lent") == nil)
    }

    @Test func onlyWhatThePersonSawGivesWay() async throws {
        FakePeer.made = []
        let room = Room(), vault = MemoryVault(), app = room.sender("Ana’s iPhone", vault: vault), bo = room.sender("Bo")
        let ana = try await letIn(room, app), his = try await letIn(room, bo)
        app.lend()
        // Bo is quicker, and Ana has not seen it.
        try await film(his, on: room)
        let first = room.sender("Ana’s iPhone", vault: vault), nothing = await first.openLent()
        #expect(nothing == nil)
        let refused = await #expect(throws: ShareFailure.self) { try await first.display!.mirror(takeover: nothing) { _, _ in FakePeer() } }
        #expect(refused?.reason == .busy && room.display.cast?.by == "Bo")
        #expect(Words.ending(refused, display: "Kitchen TV", device: "iPhone") == "Bo is showing something on Kitchen TV. To put your screen in its place, open Contrail and press Share this screen there.")
        first.leave()

        // Now she sees it, and presses the button all the same.
        try await until("Ana to see it") { ana.session?.ownerName == "Bo" }
        app.lend()
        let second = room.sender("Ana’s iPhone", vault: vault), agreed = await second.openLent()
        #expect(agreed == ana.session?.sid)
        let mirroring = Task { try await second.display!.mirror(takeover: agreed) { _, _ in FakePeer() } }
        try await until("her screen") { room.display.cast?.by == "Ana’s iPhone" }
        mirroring.cancel()
        second.leave()
        _ = try? await mirroring.value
    }
}
