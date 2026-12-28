import ContrailCore
import ContrailKit
import CoreMedia
import VideoToolbox
@preconcurrency import LiveKitWebRTC

/// Where the pictures of a mirror go in: a screen, a window, a camera or a test pattern puts them here, from any thread.
public final class MirrorFeed: @unchecked Sendable {
    let source: LKRTCVideoSource
    private let capturer: LKRTCVideoCapturer
    private let lock = NSLock()
    private var last: (buffer: CVPixelBuffer, sentAt: ContinuousClock.Instant)?
    private var size = (width: 0, height: 0)
    var resized: (@Sendable (Int, Int) -> Void)?
    /// Where the sound goes in, when there is any.
    public let sound: MirrorSound?

    /// - Parameter hasSound: whether sound comes with the pictures. There is one source of it for the whole app.
    public init(hasSound: Bool = false) {
        sound = hasSound ? .shared : nil
        source = Rtc.sending.videoSource(forScreenCast: true)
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

    /// What goes out at this moment, for whoever is sharing to see.
    public func picture() -> CGImage? {
        lock.lock()
        let buffer = last?.buffer
        lock.unlock()
        var picture: CGImage?
        if let buffer { VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &picture) }
        return picture
    }

    /// Forgets the last picture, so that nobody sees it before the next one.
    public func clear() {
        lock.lock()
        last = nil
        lock.unlock()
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
    private var sound: LKRTCAudioTrack?
    private let sender: LKRTCRtpSender
    private let limit: VideoCapability
    private var beat: Timer?

    /// - Parameter capabilities: what the display can show. The picture stays within it.
    public init(_ feed: MirrorFeed, servers: [IceServer], capabilities: Capabilities) throws {
        self.feed = feed
        limit = capabilities.video.first { $0.codec == "h264" } ?? VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 30)
        connection = try Rtc.connection(servers, ears, from: Rtc.sending)
        track = Rtc.sending.videoTrack(with: feed.source, trackId: "video")
        let start = LKRTCRtpTransceiverInit()
        start.direction = .sendOnly
        start.streamIds = ["contrail"]
        guard let transceiver = connection.addTransceiver(with: track, init: start)
        else { throw ShareFailure(.unexpected, detail: "no video could be added") }
        sender = transceiver.sender
        // Every display takes H.264, and Apple's devices encode it in hardware.
        let all = Rtc.sending.rtpSenderCapabilities(forKind: kLKRTCMediaStreamTrackKindVideo).codecs
        let h264 = all.filter {
            $0.name.uppercased() == "H264" && $0.parameters["packetization-mode"] == "1"
                && $0.parameters["profile-level-id"]?.lowercased().hasPrefix("42e0") == true
        }
        let helpers = all.filter { ["RTX", "RED", "ULPFEC", "FLEXFEC-03"].contains($0.name.uppercased()) }
        if !h264.isEmpty { try? transceiver.setCodecPreferences(h264 + helpers, error: ()) }
        if feed.sound != nil, capabilities.audio.contains("opus") {
            // It is a film and not a voice, so nothing about it is to be improved.
            let asItIs = ["googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter"]
            let source = Rtc.sending.audioSource(with: LKRTCMediaConstraints(
                mandatoryConstraints: Dictionary(uniqueKeysWithValues: asItIs.map { ($0, "false") }), optionalConstraints: nil
            ))
            sound = Rtc.sending.audioTrack(with: source, trackId: "audio")
            if let sound { connection.addTransceiver(with: sound, init: start) }
        }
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
        // WebRTC reads its first bitrate from here, and whether sound may have two channels.
        let prepared = answer.setting("H264", "x-google-start-bitrate=\(Self.startKbps);x-google-max-bitrate=\(Self.topKbps)")
            .setting("opus", "stereo=1;maxaveragebitrate=160000")
        try await connection.use(remote: LKRTCSessionDescription(type: .answer, sdp: prepared))
    }

    public func add(candidate: String, mid: String?, mline: Int32?) {
        // One candidate that makes no sense here is no reason to give up.
        connection.add(LKRTCIceCandidate(sdp: candidate, sdpMLineIndex: mline ?? 0, sdpMid: mid)) { _ in }
    }

    public func usesServer() async -> Bool { await connection.usesServer() }

    public func hold(_ isHeld: Bool) {
        track.isEnabled = !isHeld
        sender.track = isHeld ? nil : track
        sound?.isEnabled = !isHeld
    }

    /// What has gone out, for a test.
    public func soundCounts() async -> [String: Double] { await connection.soundCounts() }

    public func close() {
        beat?.invalidate()
        feed.resized = nil
        connection.close()
    }
}
