import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

/// The other device's end of a data channel: it answers from a file, and can go away in the middle of an answer.
private final class PretendChannel: FileChannel, @unchecked Sendable {
    let film: Data, drawer: FileDrawer
    private let lock = NSLock()
    private var left: Int
    private var log: [FileRequest] = []
    var isOpen: Bool { true }
    var asked: [FileRequest] { lock.withLock { log } }

    /// - Parameter pieces: how many it sends before it falls silent.
    init(_ film: Data, for drawer: FileDrawer, pieces: Int = .max) { (self.film, self.drawer, left) = (film, drawer, pieces) }

    func send(_ message: Data) {
        guard let request = try? readFileRequest(data: message) else { return }
        lock.withLock { log.append(request) }
        guard case .read(let id, _, let offset, let length) = request else { return }
        let end = min(Int(offset + length), film.count)
        for at in stride(from: Int(offset), to: end, by: 16_000) { reply(.data(id: id, data: film[at..<min(at + 16_000, end)])) }
        reply(.end(id: id))
    }

    private func reply(_ reply: FileReply) {
        let isThere = lock.withLock { left -= 1; return left >= 0 }
        if isThere, let message = try? encodeFileReply(reply: reply) { drawer.take(message) }
    }
}

private final class Got: @unchecked Sendable { var data = Data() }

@Suite struct DrawerTests {
    private let film = Data((0..<40_000).map { UInt8($0 % 251) })

    /// One part, over a channel that breaks after so many pieces and the one that takes its place.
    private func read(breakingAfter pieces: Int) async throws -> (data: Data, asked: [FileRequest]) {
        let drawer = FileDrawer(), all = Got(), first = PretendChannel(film, for: drawer, pieces: pieces), second = PretendChannel(film, for: drawer)
        drawer.use(first)
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            _ = drawer.read(file: 1, offset: 0, length: 40_000) { all.data.append($0) } done: { problem in
                if let problem { done.resume(throwing: problem) } else { done.resume() }
            }
            drawer.use(second)
        }
        return (all.data, first.asked + second.asked)
    }

    @Test(arguments: [(0, 0), (1, 16_000), (2, 32_000)]) func aPartGoesOnWhereItsChannelBroke(pieces: Int, from: Int64) async throws {
        let (data, asked) = try await read(breakingAfter: pieces)
        #expect(data == film)
        #expect(asked == [.read(id: 1, file: 1, offset: 0, length: 40_000), .read(id: 2, file: 1, offset: from, length: 40_000 - from)])
    }

    @Test func onlyTheWordThatItWasAllWasLost() async throws {
        let (data, asked) = try await read(breakingAfter: 3)
        #expect(data == film && asked.count == 1)
    }

    @Test func aWholeFileSurvivesABreak() async throws {
        let film = Data((0..<9_000_000).map { UInt8(truncatingIfNeeded: $0 / 7) }), drawer = FileDrawer()
        let first = PretendChannel(film, for: drawer, pieces: 400), second = PretendChannel(film, for: drawer)
        drawer.use(first)
        let whole = Task { try await drawer.whole(3, Int64(film.count)) }
        try await Task.sleep(for: .milliseconds(200))
        drawer.use(second)
        #expect(try await whole.value == film)
        var ids: [Int64] = []
        for case .read(let id, _, _, _) in first.asked + second.asked { ids.append(id) }
        #expect(ids == Array(Set(ids)).sorted(), "no number is used twice")
    }

    @Test func aFileThatWasCutShortIsNotTakenForAWholeOne() async {
        let drawer = FileDrawer()
        drawer.use(PretendChannel(film, for: drawer))
        await #expect(throws: FileDrawer.Problem.unreadable) { try await drawer.whole(1, 50_000) }
    }

    @Test func nothingWaitsForAChannelThatIsClosed() async {
        let drawer = FileDrawer()
        let whole = Task { try await drawer.whole(1, 40_000) }
        try? await Task.sleep(for: .milliseconds(20))
        drawer.close()
        await #expect(throws: FileDrawer.Problem.gone) { try await whole.value }
    }

    @Test func whatNobodyWantsAnyMoreIsCalledOff() async throws {
        let drawer = FileDrawer(), channel = PretendChannel(film, for: drawer, pieces: 0)
        drawer.use(channel)
        let ticket = drawer.read(file: 1, offset: 0, length: 100, got: { _ in }, done: { _ in })
        drawer.cancel(ticket)
        for _ in 0..<100 where channel.asked.count < 2 { try await Task.sleep(for: .milliseconds(5)) }
        #expect(channel.asked.last == .cancel(id: 1))
    }
}
