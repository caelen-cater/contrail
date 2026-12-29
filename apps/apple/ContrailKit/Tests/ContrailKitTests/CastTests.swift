import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

@MainActor
@Suite(.serialized) struct CastTests {
    /// A sender that the display has let in.
    private func ready(_ room: Room, _ name: String = "Ana’s Mac") async throws -> (SenderModel, DisplayLink) {
        let sender = room.sender(name)
        try await until("the code") { room.display.invitation.link != nil }
        await sender.open(link: room.display.invitation.link!)
        let link = try #require(sender.display, "\(String(describing: sender.failure))")
        try await until("the question") { room.display.question?.name == name }
        room.display.answer(room.display.question!, allow: true)
        try await link.untilReady()
        return (sender, link)
    }

    @Test func aLinkIsPlayedAndControlled() async throws {
        let room = Room()
        let (sender, ana) = try await ready(room)
        #expect(sender.known.map(\.name) == ["Kitchen TV"])
        #expect(ana.approval == .accepted(remembered: true))

        try await ana.play(address: "https://example.org/film.mp4", title: "A film")
        try await until("the picture") { room.display.phase == .starting }
        #expect(!room.display.isVideoOn, "the picture waits for the black")
        room.follow()
        try await until("the film") { room.display.phase == .live && ana.status?.state == .playing }
        #expect(room.display.isVideoOn)
        room.follow()
        #expect(room.display.cast?.title == "A film")
        #expect(ana.mine?.mode == .url)

        try await ana.setPaused(true)
        try await until("the pause") { ana.status?.state == .paused }
        try await ana.seek(to: 30_000)
        try await until("the new place") { ana.position() == 30_000 }
        try await ana.setVolume(level: 40)
        try await until("the volume") { ana.status?.volume.level == 40 }
        #expect(room.player.log.contains("volume 40"))

        var end: DisplayLink.End?
        ana.castEnded = { end = $0 }
        try await ana.stop()
        #expect(end == .done)
        try await until("the end") { room.display.phase == .ending }
        #expect(room.display.isVideoOn, "the last picture stays until the black covers it")
        room.follow()
        try await until("home") { room.display.phase == .home && !room.display.isVideoOn }
    }

    @Test func someoneNewIsAskedAbout() async throws {
        let room = Room(), bo = room.sender("Bo")
        try await until("the code") { room.display.invitation.link != nil }
        let old = room.display.invitation.link
        await bo.open(link: old!)
        try await until("the question") { room.display.question != nil }
        #expect(room.display.question?.number?.count == 2, "nobody has pressed a button on this display yet")
        room.display.answer(room.display.question!, allow: false)
        try await until("the refusal") { bo.display?.ended != nil }
        #expect(bo.display?.ended?.reason == .declined)
        #expect(room.display.question == nil)
        try await until("a new code") { room.display.invitation.link != old }
    }

    @Test func aNumberLetsSomeoneIn() async throws {
        let room = Room(), cem = room.sender("Cem")
        try await until("the code") { room.display.invitation.link != nil }
        await cem.open(link: room.display.invitation.link!)
        try await until("the number") { room.display.question?.number != nil }
        let link = try #require(cem.display)
        let number = room.display.question!.number!
        let wrong = await #expect(throws: ShareFailure.self) {
            try await link.answer(number: number == "10" ? "11" : "10")
        }
        #expect(wrong?.reason == .wrongNumber)
        try await link.answer(number: number)
        try await link.untilReady()
    }

    @Test func aSecondCastHasToAsk() async throws {
        let room = Room()
        let (_, ana) = try await ready(room, "Ana"), (_, bo) = try await ready(room, "Bo")
        try await ana.play(address: "https://example.org/a.mp4")
        try await until("Bo to see it") { bo.status?.session?.ownerName == "Ana" }
        var failure: ShareFailure?
        do { try await bo.play(address: "https://example.org/b.mp4") } catch { failure = error as? ShareFailure }
        #expect(failure?.reason == .busy)
        #expect(failure?.owner == "Ana")
        var end: DisplayLink.End?
        ana.castEnded = { end = $0 }
        try await bo.play(address: "https://example.org/b.mp4", takeover: failure?.sid)
        try await until("Ana to hear of it") { end != nil }
        if case .replaced = end {} else { Issue.record("\(String(describing: end))") }
        #expect(ana.mine == nil)
        #expect(bo.mine != nil)
    }

    @Test func aMirrorConnectsMendsAndHolds() async throws {
        FakePeer.made = []
        let room = Room()
        let (_, ana) = try await ready(room)
        room.player.log = []
        async let mirroring: Void = ana.mirror { _, capabilities in
            #expect(capabilities.video.first?.codec == "h264")
            return FakePeer()
        }
        try await until("the offer") { room.player.offers.count == 1 && FakePeer.made.first?.added == ["candidate:theirs"] }
        #expect(FakePeer.made[0].answer == "answer to offer 1")
        try await until("our candidate") { room.player.candidates.map(\.candidate) == ["candidate:ours"] }
        FakePeer.made[0].changed?(.connected)
        room.player.heard?(.connected(true))
        room.player.heard?(.firstPicture)
        room.player.heard?(.playing)
        try await mirroring
        #expect(ana.mine?.mode == .mirror)

        try await ana.setPaused(true)
        #expect(FakePeer.made[0].isHeld && ana.mine?.isHeld == true)

        FakePeer.made[0].changed?(.failed)
        try await until("another connection") { room.player.offers.last?.generation == 2 }
        #expect(FakePeer.made[0].isClosed && FakePeer.made[1].isHeld, "the new one stands still too")

        room.display.endCast()
        try await until("the end") { ana.mine == nil }
        #expect(FakePeer.made[1].isClosed)
    }

    @Test func aMirrorThatFindsNoWaySaysSo() async throws {
        FakePeer.made = []
        let room = Room()
        let (_, ana) = try await ready(room)
        let mirroring = Task { try await ana.mirror { _, _ in FakePeer() } }
        try await until("the answer") { FakePeer.made.first?.answer != nil }
        FakePeer.made[0].changed?(.failed)
        await #expect(throws: ShareFailure(.noPath)) { try await mirroring.value }
        #expect(ana.mine == nil)
        try await until("home") { room.display.cast == nil }
    }

    /// A display whose plug was pulled says nothing. What people read is that it broke, and not that it is starting up.
    @Test func aMirrorWhoseDisplayFallsSilentHasBroken() async throws {
        FakePeer.made = []
        let room = Room(), (_, ana) = try await ready(room)
        async let mirroring: Void = ana.mirror { _, _ in FakePeer() }
        try await until("the answer") { FakePeer.made.first?.answer != nil }
        FakePeer.made[0].changed?(.connected)
        room.player.heard?(.firstPicture)
        room.player.heard?(.playing)
        try await mirroring
        var end: DisplayLink.End?
        ana.castEnded = { end = $0 }
        room.isSilent = true
        FakePeer.made[0].changed?(.failed)
        try await until("the end", seconds: 14) { end != nil }
        if case .failed(let failure) = end { #expect(failure.reason == .connectionLost) } else { Issue.record("\(String(describing: end))") }
    }

    @Test func aDisplayKnowsItsDevices() async throws {
        let room = Room()
        let (sender, link) = try await ready(room)
        try await until("the device") { room.display.devices.map(\.name) == ["Ana’s Mac"] }
        sender.leave()
        #expect(link.ended != nil)
        // No address of the display is known without its announcement, and it has no site.
        sender.found([room.announcement(link.id)])
        await sender.open(sender.known[0])
        try await sender.display?.untilReady()
        #expect(room.display.question == nil, "it comes back without a question")
        room.display.forget(room.display.devices[0])
        try await until("the goodbye") { sender.display?.ended?.reason == .forgotten }
        #expect(room.display.devices.isEmpty)
    }

    @Test func aDisplayGetsAnotherName() async throws {
        let room = Room(), (sender, link) = try await ready(room)
        try await until("the display to be remembered") { sender.known.map(\.name) == ["Kitchen TV"] }
        room.display.change { $0.name = "Attic" }
        try await until("the new name") { link.name == "Attic" && sender.known.map(\.name) == ["Attic"] }
    }

    @Test func nonsenseIsRefusedHere() async throws {
        let sender = Room().sender("Ana")
        await sender.open(link: "https://example.org")
        #expect(sender.failure?.reason == .badLink)
        await sender.open(code: "K7 4M9")
        #expect(sender.failure?.reason == .badCode)
        let room = Room(), (_, ana) = try await ready(room)
        await #expect(throws: ShareFailure(.badAddress)) { try await ana.play(address: "file:///etc/passwd") }
        await #expect(throws: ShareFailure(.badAddress)) { try await ana.play(address: "film.mp4") }
    }
}
