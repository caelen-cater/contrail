import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

@MainActor
@Suite(.serialized) struct SharingTests {
    private func letIn(_ room: Room, _ sharing: Sharing) async throws {
        try await until("the code") { room.display.invitation.link != nil }
        let link = room.display.invitation.link!
        await sharing.reach { await $0.open(link: link) }
        try await until("the question") { room.display.question != nil }
        room.display.answer(room.display.question!, allow: true)
    }

    private func film(_ sharing: Sharing) async { await sharing.play(address: "https://example.org/film.mp4", title: "A film") }

    @Test func theScenesFollowOneAnother() async throws {
        let room = Room(), sharing = Sharing(room.sender("Ana’s iPhone"))
        func scene() -> SendView.Scene { sharing.view(device: "iPhone").scene }
        #expect(scene() == .home)
        try await until("the code") { room.display.invitation.link != nil }
        let link = room.display.invitation.link!
        await sharing.reach { await $0.open(link: link) }
        try await until("the question") { if case .number = scene() { true } else { false } }
        room.display.answer(room.display.question!, allow: true)
        try await until("the choice") { scene() == .ready }
        #expect(sharing.view(device: "iPhone").display == "Kitchen TV")

        await film(sharing)
        room.follow()
        try await until("the film") { if case .remote(let playing) = scene() { playing.state == .playing && playing.owner == nil && playing.title == "A film" } else { false } }
        #expect(Words.heading(sharing.view(device: "iPhone")) == ("Playing on Kitchen\u{a0}TV", "You can leave. It goes on without this iPhone."))
        sharing.stop()
        try await until("the choice again") { scene() == .ready && sharing.source == nil }
        sharing.leave()
        #expect(scene() == .home)
        #expect(sharing.view(device: "iPhone").choices.map(\.name) == ["Kitchen TV"])
    }

    @Test func whatWasChosenFirstWaitsForADisplay() async throws {
        let room = Room(), sharing = Sharing(room.sender("Bo"))
        await film(sharing)
        #expect(sharing.wish == .link && Words.heading(sharing.view(device: "iPhone")).title == "Where should your link go?")
        try await until("the code") { room.display.invitation.link != nil }
        let link = room.display.invitation.link!
        Task { await sharing.reach { await $0.open(link: link) } }
        try await until("the question") { room.display.question != nil }
        room.display.answer(room.display.question!, allow: true)
        try await until("the film") { sharing.isOn }
        #expect(sharing.wish == nil && sharing.source == .link)
    }

    @Test func somebodyElsesCastIsReplacedOnlyWhenAsked() async throws {
        let room = Room(), ana = Sharing(room.sender("Ana")), bo = Sharing(room.sender("Bo"))
        try await letIn(room, ana)
        try await letIn(room, bo)
        await film(ana)
        room.follow()
        try await until("the film") { ana.isOn }
        await film(bo)
        #expect(bo.view(device: "iPhone").scene == .replace(owner: "Ana"))
        bo.replace()
        try await until("the other film") { bo.isOn }
        try await until("the news") { ana.note == .replaced }
        #expect(Words.line(ana.view(device: "iPhone")) == "It took the place of what you were showing.")
        try await until("Bo’s film") { if case .remote = ana.view(device: "iPhone").scene { true } else { false } }
        if case .remote(let playing) = ana.view(device: "iPhone").scene { #expect(playing.owner == "Bo") } else { Issue.record("Ana sees no remote") }
    }

    /// The screen of an iPhone is sent by an extension, which has the same keys and a connection of its own.
    @Test func aScreenSentByAnotherPartOfTheAppIsOurs() async throws {
        let room = Room(), vault = MemoryVault()
        func part() -> SenderModel { room.sender("Cem’s iPhone", vault: vault) }
        let app = Sharing(part())
        try await letIn(room, app)
        try await until("the choice") { app.view(device: "iPhone").scene == .ready }
        app.sender.found([room.announcement(app.display!.id)])
        #expect(app.sender.lend())
        let other = part()
        await other.openLent()
        let link = try #require(other.display, "\(String(describing: other.failure))")
        Task { try? await link.mirror { _, _ in FakePeer() } }
        try await until("the offer") { !room.player.offers.isEmpty }
        room.player.heard?(.firstPicture)
        room.player.heard?(.playing)
        room.follow()
        try await until("the screen") { app.view(device: "iPhone").scene == .mirror(isHeld: false) }
        #expect(app.view(device: "iPhone").isElsewhere)

        var end: DisplayLink.End?
        link.castEnded = { end = $0 }
        app.stop()
        try await until("the end there") { end != nil }
        try await until("the end here") { app.view(device: "iPhone").scene == .ready }
    }

    @Test func aNameIsKeptForAllPartsOfTheApp() {
        let room = Room(), vault = MemoryVault()
        let one = room.sender("iPhone", vault: vault)
        one.rename("  Caelen’s phone ")
        #expect(one.name == "Caelen’s phone" && room.sender("iPhone", vault: vault).name == "Caelen’s phone")
        one.rename("")
        #expect(one.name == "iPhone" && room.sender("iPhone", vault: vault).name == "iPhone")
    }

    @Test func noWordIsOneOfOurs() {
        var view = SendView()
        view.display = "Kitchen TV"
        var said: [String] = []
        let film = SendView.Playing(title: "A film", duration: 60_000)
        let scenes: [SendView.Scene] = [.home, .finding, .ready, .asking, .queue, .approve(until: Date()), .number(until: Date()), .sending, .replace(owner: nil), .mirror(isHeld: false), .mirror(isHeld: true), .remote(film)]
            + ShareFailure.Reason.allCases.map { .trouble(ShareFailure($0)) }
        for scene in scenes {
            view.scene = scene
            let heading = Words.heading(view)
            #expect(!heading.title.isEmpty)
            said += [heading.title, heading.body]
        }
        for words in said { #expect(words.firstMatch(of: /(?i)\b(relay|peer|pairing|session|webrtc)\b|\u{2014}/) == nil, "\(words)") }
    }
}
