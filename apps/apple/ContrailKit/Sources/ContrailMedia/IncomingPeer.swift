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
    /// The files of the other device can be read here.
    var hasFiles: (() -> Void)?
    var resized: ((CGSize) -> Void)?
    var changed: ((PeerState) -> Void)?
    var found: ((String, String?, Int32?) -> Void)?
    private(set) var sound: LKRTCAudioTrack?
    let files: FileDrawer

    private let ears = ConnectionEars()
    private let connection: LKRTCPeerConnection
    private var video: LKRTCVideoTrack?
    private let eye = FirstLook()
    #if DEBUG
    private let clock = PictureClock()
    #endif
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
                #if DEBUG
                track.add(clock)
                #endif
            } else if let track = track as? LKRTCAudioTrack {
                sound = track
                track.source.volume = volume
            }
        }
        ears.opened = { [weak self] channel in
            guard let self, channel.label == fileChannelLabel() else { return }
            files.use(DrawerChannel(channel, files))
            hasFiles?()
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

    #if DEBUG
    /// What has come in, for a test.
    func counts() async -> [String: Double] { await connection.soundCounts().merging(clock.counts) { $1 } }
    #endif

    func close() {
        video?.remove(eye)
        #if DEBUG
        video?.remove(clock)
        #endif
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

/// WebRTC's data channel for a drawer.
private final class DrawerChannel: NSObject, FileChannel, LKRTCDataChannelDelegate, @unchecked Sendable {
    private let channel: LKRTCDataChannel
    private weak var drawer: FileDrawer?

    init(_ channel: LKRTCDataChannel, _ drawer: FileDrawer) {
        self.channel = channel
        self.drawer = drawer
        super.init()
        channel.delegate = self
    }

    var isOpen: Bool { channel.readyState == .open }
    func send(_ message: Data) { channel.sendData(LKRTCDataBuffer(data: message, isBinary: true)) }
    func dataChannelDidChangeState(_: LKRTCDataChannel) { drawer?.opened() }
    func dataChannel(_: LKRTCDataChannel, didReceiveMessageWith buffer: LKRTCDataBuffer) { drawer?.take(buffer.data) }
}
