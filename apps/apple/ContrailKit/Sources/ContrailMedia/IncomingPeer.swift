import ContrailCore
import ContrailKit
import Foundation
@preconcurrency import LiveKitWebRTC

/// The receiving end of a mirror or a file cast.
@MainActor
final class IncomingPeer {
    let generation: Int64
    /// The first picture has come in.
    var seen: ((LKRTCVideoTrack) -> Void)?
    var resized: ((CGSize) -> Void)?
    var changed: ((PeerState) -> Void)?
    var found: ((String, String?, Int32?) -> Void)?
    private(set) var sound: LKRTCAudioTrack?
    let files: FileDrawer

    private let ears = ConnectionEars()
    private let connection: LKRTCPeerConnection
    private var video: LKRTCVideoTrack?
    private let eye = FirstLook()
    private var isAnswered = false
    private var held: [LKRTCIceCandidate] = []
    var volume = 1.0 { didSet { sound?.source.volume = volume } }

    init(generation: Int64, servers: [IceServer], files: FileDrawer) throws {
        self.generation = generation
        self.files = files
        connection = try Rtc.connection(servers, ears)
        ears.changed = { [weak self] in self?.changed?($0) }
        ears.found = { [weak self] in self?.found?($0, $1, $2) }
        ears.got = { [weak self] track in
            guard let self else { return }
            if let track = track as? LKRTCVideoTrack, video == nil {
                video = track
                eye.seen = { [weak self] in self?.seen?(track) }
                eye.resized = { [weak self] in self?.resized?($0) }
                track.add(eye)
            } else if let track = track as? LKRTCAudioTrack {
                sound = track
                track.source.volume = volume
            }
        }
        ears.opened = { [weak self] channel in
            if channel.label == fileChannelLabel() { self?.files.use(channel) }
        }
    }

    func answer(_ offer: String) async throws -> String {
        try await connection.use(remote: LKRTCSessionDescription(type: .offer, sdp: offer))
        // Without being asked for two channels, a browser sends one.
        let made = try await connection.answer()
        let answer = LKRTCSessionDescription(type: .answer, sdp: made.sdp.setting("opus", "stereo=1;sprop-stereo=1"))
        try await connection.use(local: answer)
        isAnswered = true
        let early = held
        held = []
        for candidate in early { try? await connection.add(candidate) }
        return answer.sdp
    }

    func add(_ candidate: RtcCandidate) {
        guard !candidate.candidate.isEmpty else { return }
        let candidate = LKRTCIceCandidate(
            sdp: candidate.candidate, sdpMLineIndex: candidate.sdpMlineIndex ?? 0, sdpMid: candidate.sdpMid
        )
        if isAnswered { connection.add(candidate) { _ in } } else { held.append(candidate) }
    }

    func soundCounts() async -> [String: Double] { await connection.soundCounts() }

    func close() {
        video?.remove(eye)
        connection.close()
    }
}

/// Sees when the first picture is there, and how large the pictures are.
private final class FirstLook: NSObject, LKRTCVideoRenderer, @unchecked Sendable {
    var seen: (@MainActor () -> Void)?
    var resized: (@MainActor (CGSize) -> Void)?
    private let lock = NSLock()
    private var hasSeen = false

    func setSize(_ size: CGSize) { DispatchQueue.main.async { MainActor.assumeIsolated { self.resized?(size) } } }
    func renderFrame(_ frame: LKRTCVideoFrame?) {
        guard frame != nil else { return }
        lock.lock()
        defer { lock.unlock() }
        guard !hasSeen else { return }
        hasSeen = true
        DispatchQueue.main.async { MainActor.assumeIsolated { self.seen?() } }
    }
}

/// Files of the other device, read a part at a time over its data channel.
final class FileDrawer: NSObject, LKRTCDataChannelDelegate, @unchecked Sendable {
    enum Problem: Error { case unreadable, gone }

    private static let mostReads = 4

    private struct Read {
        let file: Int64, offset: Int64, length: Int64
        let got: @Sendable (Data) -> Void, done: @Sendable ((any Error)?) -> Void
    }

    private let queue = DispatchQueue(label: "sh.contrail.drawer")
    private var channel: LKRTCDataChannel?
    private var next: Int64 = 0
    private var waiting: [(id: Int64, read: Read)] = []
    private var open: [Int64: Read] = [:]
    private var isClosed = false
    /// Told whenever something comes in.
    var heard: (@Sendable () -> Void)?

    func use(_ channel: LKRTCDataChannel) {
        queue.async { [self] in
            self.channel = channel
            channel.delegate = self
            // The old channel answers nothing any more: ask again.
            waiting = open.sorted { $0.key < $1.key }.map { ($0.key, $0.value) } + waiting
            open = [:]
            ask()
        }
    }

    /// Reads a part of a file. `got` comes for each piece, in order, and `done` once.
    func read(
        file: Int64, offset: Int64, length: Int64, got: @escaping @Sendable (Data) -> Void,
        done: @escaping @Sendable ((any Error)?) -> Void
    ) -> Int64 {
        queue.sync {
            guard !isClosed else {
                done(Problem.gone)
                return -1
            }
            next += 1
            waiting.append((next, Read(file: file, offset: offset, length: min(length, Int64(fileReadLimit())), got: got, done: done)))
            ask()
            return next
        }
    }

    func cancel(_ id: Int64) {
        queue.async { [self] in
            waiting.removeAll { $0.id == id }
            guard open.removeValue(forKey: id) != nil else { return }
            send(.cancel(id: id))
            ask()
        }
    }

    func close() {
        queue.async { [self] in
            isClosed = true
            let all = Array(open.values) + waiting.map(\.read)
            (open, waiting, channel) = ([:], [], nil)
            for read in all { read.done(Problem.gone) }
        }
    }

    private func ask() {
        guard let channel, channel.readyState == .open else { return }
        while open.count < Self.mostReads, !waiting.isEmpty {
            let (id, read) = waiting.removeFirst()
            open[id] = read
            send(.read(id: id, file: read.file, offset: read.offset, length: read.length))
        }
    }

    private func send(_ request: FileRequest) {
        guard let data = try? encodeFileRequest(request: request) else { return }
        channel?.sendData(LKRTCDataBuffer(data: data, isBinary: true))
    }

    func dataChannelDidChangeState(_: LKRTCDataChannel) { queue.async { self.ask() } }

    func dataChannel(_: LKRTCDataChannel, didReceiveMessageWith buffer: LKRTCDataBuffer) {
        let message = buffer.data
        queue.async { [self] in
            guard let reply = try? readFileReply(data: message) else { return }
            heard?()
            switch reply {
            case .data(let id, let data): open[id]?.got(data)
            case .end(let id): open.removeValue(forKey: id)?.done(nil)
            case .failed(let id, _): open.removeValue(forKey: id)?.done(Problem.unreadable)
            case .other: break
            }
            ask()
        }
    }
}
