import ContrailCore
import ContrailKit
import Foundation
@preconcurrency import LiveKitWebRTC

/// The sending end of a file cast: it reads whatever part of the file the display asks for (PROTOCOL.md, section 13).
@MainActor
public final class FilePeer: Peer {
    public var changed: ((PeerState) -> Void)?
    public var found: ((String, String?, Int32?) -> Void)?

    private let ears = ConnectionEars()
    private let connection: LKRTCPeerConnection
    private let channel: LKRTCDataChannel
    private let desk: FileDesk

    /// - Parameters:
    ///   - number: what the display calls this file.
    ///   - gone: told when the file cannot be read any more.
    public init(_ file: URL, number: Int64, servers: [IceServer], gone: @escaping @MainActor () -> Void) throws {
        connection = try Rtc.connection(servers, ears)
        let settings = LKRTCDataChannelConfiguration()
        settings.isOrdered = true
        guard let channel = connection.dataChannel(forLabel: fileChannelLabel(), configuration: settings)
        else { throw ShareFailure(.unexpected, detail: "no data channel could be made") }
        self.channel = channel
        desk = try FileDesk(file, number: number, channel: channel, gone: gone)
        channel.delegate = desk
        ears.changed = { [weak self] in self?.changed?($0) }
        ears.found = { [weak self] in self?.found?($0, $1, $2) }
    }

    public func offer() async throws -> String {
        let offer = try await connection.offer()
        try await connection.use(local: offer)
        return offer.sdp
    }

    public func accept(answer: String) async throws {
        try await connection.use(remote: LKRTCSessionDescription(type: .answer, sdp: answer))
    }

    public func add(candidate: String, mid: String?, mline: Int32?) {
        connection.add(LKRTCIceCandidate(sdp: candidate, sdpMLineIndex: mline ?? 0, sdpMid: mid)) { _ in }
    }

    public func usesServer() async -> Bool { await connection.usesServer() }
    public func hold(_ isHeld: Bool) {}
    public func close() {
        desk.stop()
        connection.close()
    }
}

/// Answers the display's questions for parts of one file, on a queue of its own.
private final class FileDesk: NSObject, LKRTCDataChannelDelegate, @unchecked Sendable {
    /// No more than this waits in the channel.
    private static let mostWaiting: UInt64 = 1 << 20

    private let queue = DispatchQueue(label: "sh.contrail.file")
    private let file: FileHandle
    private let size: UInt64
    private let number: Int64
    private let channel: LKRTCDataChannel
    private let gone: @MainActor () -> Void
    private var reads: [(id: Int64, at: UInt64, end: UInt64)] = []
    private var isOver = false

    init(_ url: URL, number: Int64, channel: LKRTCDataChannel, gone: @escaping @MainActor () -> Void) throws {
        do {
            file = try FileHandle(forReadingFrom: url)
            size = try file.seekToEnd()
        } catch {
            throw ShareFailure(.fileGone, detail: "\(error)")
        }
        self.number = number
        self.channel = channel
        self.gone = gone
    }

    func stop() {
        queue.async { [self] in
            isOver = true
            reads = []
            try? file.close()
        }
    }

    func dataChannelDidChangeState(_ channel: LKRTCDataChannel) {}

    func dataChannel(_: LKRTCDataChannel, didReceiveMessageWith buffer: LKRTCDataBuffer) {
        let message = buffer.data
        queue.async { [self] in
            guard let request = try? readFileRequest(data: message) else { return }
            switch request {
            case .read(let id, let file, let offset, let length):
                guard file == number else { return send(.failed(id: id, detail: "no such file")) }
                reads.append((id, UInt64(offset), min(size, UInt64(offset) + UInt64(length))))
                pump()
            case .cancel(let id): reads.removeAll { $0.id == id }
            case .other: break
            }
        }
    }

    func dataChannel(_: LKRTCDataChannel, didChangeBufferedAmount _: UInt64) { queue.async { self.pump() } }

    private func pump() {
        while !isOver, !reads.isEmpty, channel.readyState == .open, channel.bufferedAmount < Self.mostWaiting {
            // Every open read moves on in turn, so that a short one does not wait for a long one.
            var read = reads.removeFirst()
            guard read.at < read.end else {
                send(.end(id: read.id))
                continue
            }
            do {
                try file.seek(toOffset: read.at)
                let count = min(Int(fileDataLimit()), Int(read.end - read.at))
                guard let data = try file.read(upToCount: count), !data.isEmpty else { throw CocoaError(.fileReadUnknown) }
                send(.data(id: read.id, data: data))
                read.at += UInt64(data.count)
                reads.append(read)
            } catch {
                send(.failed(id: read.id, detail: "the file cannot be read any more"))
                let gone = gone
                Task { @MainActor in gone() }
            }
        }
    }

    private func send(_ reply: FileReply) {
        guard let data = try? encodeFileReply(reply: reply) else { return }
        channel.sendData(LKRTCDataBuffer(data: data, isBinary: true))
    }
}
