import ContrailCore
import ContrailKit
import CoreMedia
@preconcurrency import LiveKitWebRTC

/// Where the pictures of a mirror go in: a screen, a window, a camera or a test pattern puts them here, from any thread.
public final class MirrorFeed: @unchecked Sendable {
    let source: LKRTCVideoSource
    private let capturer: LKRTCVideoCapturer
    private let lock = NSLock()
    private var last: (buffer: CVPixelBuffer, sentAt: ContinuousClock.Instant)?
    private var size = (width: 0, height: 0)
    var resized: (@Sendable (Int, Int) -> Void)?

    public init() {
        source = Rtc.factory.videoSource(forScreenCast: true)
        capturer = LKRTCVideoCapturer(delegate: source)
    }

    public func put(_ buffer: CVPixelBuffer, at time: CMTime? = nil) {
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        lock.lock()
        last = (buffer, .now)
        let isNew = size != (width, height)
        size = (width, height)
        let resized = resized
        lock.unlock()
        if isNew { resized?(width, height) }
        send(buffer, at: time)
    }

    /// A screen on which nothing moves gives no pictures. The last one goes out again, so that a display that has just
    /// come, or has lost something, gets it too.
    func again(after idle: Duration) {
        lock.lock()
        let last = last
        lock.unlock()
        if let last, last.sentAt.duration(to: .now) > idle { send(last.buffer, at: nil) }
    }

    var current: (width: Int, height: Int) {
        lock.lock()
        defer { lock.unlock() }
        return size
    }

    private func send(_ buffer: CVPixelBuffer, at time: CMTime?) {
        let time = time.map { CMTimeGetSeconds($0) } ?? CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()))
        let frame = LKRTCVideoFrame(
            buffer: LKRTCCVPixelBuffer(pixelBuffer: buffer), rotation: ._0, timeStampNs: Int64(time * 1_000_000_000)
        )
        source.capturer(capturer, didCapture: frame)
    }
}

/// The sending end of a mirror.
@MainActor
public final class MirrorPeer: Peer {
    public var changed: ((PeerState) -> Void)?
    public var found: ((String, String?, Int32?) -> Void)?

    /// What a connection starts at. WebRTC begins at 300 kbit/s, which makes the first seconds a blur.
    private static let startKbps = 6_000, topKbps = 20_000

    private let feed: MirrorFeed
    private let ears = ConnectionEars()
    private let connection: LKRTCPeerConnection
    private let track: LKRTCVideoTrack
    private let sender: LKRTCRtpSender
    private let limit: VideoCapability
    private var beat: Timer?

    /// - Parameter capabilities: what the display can show. The picture stays within it.
    public init(_ feed: MirrorFeed, servers: [IceServer], capabilities: Capabilities) throws {
        self.feed = feed
        limit = capabilities.video.first { $0.codec == "h264" } ?? VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 30)
        connection = try Rtc.connection(servers, ears)
        track = Rtc.factory.videoTrack(with: feed.source, trackId: "video")
        let start = LKRTCRtpTransceiverInit()
        start.direction = .sendOnly
        start.streamIds = ["contrail"]
        guard let transceiver = connection.addTransceiver(with: track, init: start)
        else { throw ShareFailure(.unexpected, detail: "no video could be added") }
        sender = transceiver.sender
        // Every display takes H.264, and Apple's devices encode it in hardware.
        let all = Rtc.factory.rtpSenderCapabilities(forKind: kLKRTCMediaStreamTrackKindVideo).codecs
        let h264 = all.filter {
            $0.name.uppercased() == "H264" && $0.parameters["packetization-mode"] == "1"
                && $0.parameters["profile-level-id"]?.lowercased().hasPrefix("42e0") == true
        }
        let helpers = all.filter { ["RTX", "RED", "ULPFEC", "FLEXFEC-03"].contains($0.name.uppercased()) }
        if !h264.isEmpty { try? transceiver.setCodecPreferences(h264 + helpers, error: ()) }
        ears.changed = { [weak self] in self?.changed?($0) }
        ears.found = { [weak self] in self?.found?($0, $1, $2) }
        fit(feed.current.width, feed.current.height)
        // People resize the window they share.
        feed.resized = { [weak self] width, height in
            Task { @MainActor in self?.fit(width, height) }
        }
        beat = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [feed] _ in feed.again(after: .milliseconds(240)) }
    }

    /// Keeps the picture within what the display can take.
    private func fit(_ width: Int, _ height: Int) {
        let parameters = sender.parameters
        guard let encoding = parameters.encodings.first else { return }
        let scale = max(1, Double(width) / Double(limit.width), Double(height) / Double(limit.height))
        let pixels = width > 0 ? Double(width * height) / (scale * scale) : 1920 * 1080
        encoding.scaleResolutionDownBy = NSNumber(value: scale)
        encoding.maxFramerate = NSNumber(value: limit.fps)
        encoding.maxBitrateBps = NSNumber(value: Int(min(Double(Self.topKbps), max(2_500, pixels * 0.006)) * 1_000))
        parameters.degradationPreference = NSNumber(value: LKRTCDegradationPreference.maintainResolution.rawValue)
        sender.parameters = parameters
    }

    public func offer() async throws -> String {
        let offer = try await connection.offer()
        try await connection.use(local: offer)
        return offer.sdp
    }

    public func accept(answer: String) async throws {
        try await connection.use(remote: LKRTCSessionDescription(type: .answer, sdp: raiseBitrates(answer)))
    }

    /// WebRTC reads its first bitrate from here.
    private func raiseBitrates(_ sdp: String) -> String {
        let lines = sdp.components(separatedBy: "\r\n")
        let video = Set(lines.compactMap { line -> String? in
            guard line.hasPrefix("a=rtpmap:"), line.uppercased().contains(" H264/") else { return nil }
            return line.dropFirst("a=rtpmap:".count).split(separator: " ").first.map(String.init)
        })
        return lines.map { line in
            guard line.hasPrefix("a=fmtp:"), let payload = line.dropFirst("a=fmtp:".count).split(separator: " ").first,
                  video.contains(String(payload)) else { return line }
            return line + ";x-google-start-bitrate=\(Self.startKbps);x-google-max-bitrate=\(Self.topKbps)"
        }.joined(separator: "\r\n")
    }

    public func add(candidate: String, mid: String?, mline: Int32?) {
        // One candidate that makes no sense here is no reason to give up.
        connection.add(LKRTCIceCandidate(sdp: candidate, sdpMLineIndex: mline ?? 0, sdpMid: mid)) { _ in }
    }

    public func usesServer() async -> Bool { await connection.usesServer() }

    public func hold(_ isHeld: Bool) { track.isEnabled = !isHeld; sender.track = isHeld ? nil : track }

    public func close() {
        beat?.invalidate()
        feed.resized = nil
        connection.close()
    }
}
