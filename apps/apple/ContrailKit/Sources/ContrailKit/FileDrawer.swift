import ContrailCore
import Foundation

/// The data channel of a file cast, as far as a drawer needs one.
public protocol FileChannel: AnyObject, Sendable {
    var isOpen: Bool { get }
    func send(_ message: Data)
}

/// Files of the other device, read a part at a time over its data channel (PROTOCOL.md, section 13). A channel can break in
/// the middle of a part. The one that takes its place is then asked for the rest, and nothing comes twice.
public final class FileDrawer: @unchecked Sendable {
    public enum Problem: Error { case unreadable, gone }

    private static let mostReads = 4

    private struct Read {
        /// What whoever wanted it knows it by.
        let ticket: Int64
        let file: Int64, offset: Int64, length: Int64
        let got: @Sendable (Data) -> Void, done: @Sendable ((any Error)?) -> Void
        /// How much of it has been handed on.
        var received: Int64 = 0
    }

    private let queue = DispatchQueue(label: "sh.contrail.drawer")
    private var channel: (any FileChannel)?
    private var lastTicket: Int64 = 0, lastID: Int64 = 0
    private var waiting: [Read] = []
    /// By the number that the other device knows a read by. It is never used for another, not even for the same part again.
    private var open: [Int64: Read] = [:]
    private var isClosed = false
    /// Told whenever something comes in. Set it before the first channel.
    public var heard: (@Sendable () -> Void)?

    public init() {}

    /// Reads from this channel from now on.
    public func use(_ channel: any FileChannel) {
        queue.async { [self] in
            guard !isClosed else { return }
            self.channel = channel
            // The old channel answers nothing any more.
            waiting = open.values.sorted { $0.ticket < $1.ticket } + waiting
            open = [:]
            ask()
        }
    }

    /// The channel has opened.
    public func opened() { queue.async { self.ask() } }

    /// Something has come in on a channel.
    public func take(_ message: Data) {
        queue.async { [self] in
            guard let reply = try? readFileReply(data: message) else { return }
            heard?()
            switch reply {
            case .data(let id, let data):
                guard var read = open[id] else { break }
                read.received += Int64(data.count)
                guard read.received <= read.length else {
                    end(id, Problem.unreadable)
                    send(.cancel(id: id))
                    break
                }
                open[id] = read
                read.got(data)
            // A file that was cut short since it was offered would put everything after this in the wrong place.
            case .end(let id): end(id, open[id].map { $0.received < $0.length } == true ? Problem.unreadable : nil)
            case .failed(let id, _): end(id, Problem.unreadable)
            case .other: break
            }
            ask()
        }
    }

    /// Reads a part of a file. `got` comes for each piece, in order, and `done` once.
    public func read(
        file: Int64, offset: Int64, length: Int64, got: @escaping @Sendable (Data) -> Void,
        done: @escaping @Sendable ((any Error)?) -> Void
    ) -> Int64 {
        queue.sync {
            guard !isClosed else {
                done(Problem.gone)
                return -1
            }
            lastTicket += 1
            waiting.append(Read(ticket: lastTicket, file: file, offset: offset, length: min(length, Int64(fileReadLimit())), got: got, done: done))
            ask()
            return lastTicket
        }
    }

    public func cancel(_ ticket: Int64) {
        queue.async { [self] in
            waiting.removeAll { $0.ticket == ticket }
            guard let id = open.first(where: { $0.value.ticket == ticket })?.key else { return }
            open[id] = nil
            send(.cancel(id: id))
            ask()
        }
    }

    public func close() {
        queue.async { [self] in
            isClosed = true
            let all = Array(open.values) + waiting
            (open, waiting, channel) = ([:], [], nil)
            for read in all { read.done(Problem.gone) }
        }
    }

    /// A whole file, for a picture.
    public func whole(_ file: Int64, _ size: Int64) async throws -> Data {
        guard size <= 1 << 28 else { throw Problem.unreadable }
        let all = Box(), step = Int64(fileReadLimit())
        for offset in stride(from: Int64(0), to: size, by: Int64.Stride(step)) {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                _ = read(file: file, offset: offset, length: min(step, size - offset)) { all.data.append($0) } done: { error in
                    if let error { continuation.resume(throwing: error) } else { continuation.resume() }
                }
            }
        }
        return all.data
    }

    /// Filled on the drawer's queue only, one part after another.
    private final class Box: @unchecked Sendable { var data = Data() }

    private func end(_ id: Int64, _ problem: Problem?) { open.removeValue(forKey: id)?.done(problem) }

    private func ask() {
        guard let channel, channel.isOpen else { return }
        while open.count < Self.mostReads, !waiting.isEmpty {
            let read = waiting.removeFirst()
            // All of it had come in, and only the word that this was the end was lost.
            if read.received > 0, read.received == read.length {
                read.done(nil)
                continue
            }
            lastID += 1
            open[lastID] = read
            send(.read(id: lastID, file: read.file, offset: read.offset + read.received, length: read.length - read.received))
        }
    }

    private func send(_ request: FileRequest) {
        if let message = try? encodeFileRequest(request: request) { channel?.send(message) }
    }
}
