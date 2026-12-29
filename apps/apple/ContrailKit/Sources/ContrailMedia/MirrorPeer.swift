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
    private var last: Shot?
    private struct Shot { var buffer: CVPixelBuffer, sentAt: ContinuousClock.Instant, crop: CGRect?, turn: LKRTCVideoRotation }
    private var size = (width: 0, height: 0)
    /// How many pictures are on their way through the encoder, and when the last one went there.
    private var held = 0, heldAt: ContinuousClock.Instant?
    /// An encoder that falls behind would collect them. Each takes several megabytes, of which the extension that sends the screen
    /// of an iPhone has few, and each makes everything after it later. So the next one is left out.
    private static let mostHeld = 3
    #if DEBUG
    private var given = 0, leftOut = 0
    /// How many pictures were given and how many of those were left out, for a test.
    var counts: [String: Double] { lock.withLock { ["video.given": Double(given), "video.left out": Double(leftOut)] } }
    #endif
    private var resized: (@Sendable (Int, Int) -> Void)?
    /// Where the sound goes in, when there is any.
    public let sound: MirrorSound?

    /// - Parameters:
    ///   - hasSound: whether sound comes with the pictures. There is one source of it for the whole app.
    ///   - isScreen: whether it shows letters, which have to stay sharp, and not a room.
    public init(hasSound: Bool = false, isScreen: Bool = true) {
        sound = hasSound ? .shared : nil
        source = Rtc.sending.videoSource(forScreenCast: isScreen)
        capturer = LKRTCVideoCapturer(delegate: source)
    }

    /// - Parameters:
    ///   - crop: the part of the buffer that has something in it, in its own pixels.
    ///   - orientation: how it has to be turned to stand upright.
    public func put(_ buffer: CVPixelBuffer, at time: CMTime? = nil, crop: CGRect? = nil, orientation: CGImagePropertyOrientation = .up) {
        let whole = CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer))
        let part = crop?.intersection(whole).even, isPart = part.map { $0.width > 2 && $0.height > 2 && $0 != whole } ?? false
        let shot = Shot(buffer: buffer, sentAt: .now, crop: isPart ? part : nil, turn: orientation.turn)
        let size = isPart ? part!.size : whole.size, isAcross = shot.turn == LKRTCVideoRotation._90 || shot.turn == LKRTCVideoRotation._270
        let width = Int(isAcross ? size.height : size.width), height = Int(isAcross ? size.width : size.height)
        lock.lock()
        last = shot
        let isNew = self.size != (width, height)
        self.size = (width, height)
        let resized = resized
        lock.unlock()
        if isNew { resized?(width, height) }
        send(shot, at: time)
    }

    /// Told when the pictures get another size, on the thread that they come from. Only the last one who asks is told.
    func whenResized(_ work: (@Sendable (Int, Int) -> Void)?) {
        lock.lock()
        resized = work
        lock.unlock()
    }

    /// A screen on which nothing moves gives no pictures. The last one goes out again, so that a display that has just
    /// come, or has lost something, gets it too.
    func again(after idle: Duration) {
        lock.lock()
        let last = last
        lock.unlock()
        if let last, last.sentAt.duration(to: .now) > idle { send(last, at: nil) }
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

    private func letGo() {
        lock.lock()
        held -= 1
        lock.unlock()
    }

    private func send(_ shot: Shot, at time: CMTime?) {
        lock.lock()
        // Somebody who keeps pictures for another reason must not hold up the rest for ever.
        let isTooMuch = held >= Self.mostHeld && heldAt.map { $0.duration(to: .now) < .milliseconds(500) } == true
        #if DEBUG
        given += 1
        if isTooMuch { leftOut += 1 }
        #endif
        if !isTooMuch { (held, heldAt) = (held + 1, .now) }
        lock.unlock()
        if isTooMuch { return }
        let time = time.map { CMTimeGetSeconds($0) } ?? CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()))
        let buffer = shot.crop.map { crop in
            HeldPicture(
                pixelBuffer: shot.buffer, adaptedWidth: Int32(crop.width), adaptedHeight: Int32(crop.height),
                cropWidth: Int32(crop.width), cropHeight: Int32(crop.height), cropX: Int32(crop.minX), cropY: Int32(crop.minY)
            )
        } ?? HeldPicture(pixelBuffer: shot.buffer)
        buffer.gone = { [weak self] in self?.letGo() }
        let frame = LKRTCVideoFrame(buffer: buffer, rotation: shot.turn, timeStampNs: Int64(time * 1_000_000_000))
        source.capturer(capturer, didCapture: frame)
    }
}

/// A picture that says when nobody needs it any more.
private final class HeldPicture: LKRTCCVPixelBuffer {
    var gone: (@Sendable () -> Void)?
    deinit { gone?() }
}

private extension CGRect {
    /// Video has colours for every other pixel only, so both sides are even, and so are both edges.
    var even: CGRect {
        let left = (minX / 2).rounded(.up) * 2, top = (minY / 2).rounded(.up) * 2
        return CGRect(x: left, y: top, width: ((maxX - left) / 2).rounded(.down) * 2, height: ((maxY - top) / 2).rounded(.down) * 2)
    }
}

private extension CGImagePropertyOrientation {
    /// A screen that lies on its side comes as it stands in the device, with a note on where its top is.
    var turn: LKRTCVideoRotation {
        switch self {
        case .left, .leftMirrored: ._90
        case .down, .downMirrored: ._180
        case .right, .rightMirrored: ._270
        default: ._0
        }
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
        feed.whenResized { [weak self] width, height in
            Task { @MainActor in self?.fit(width, height) }
        }
        #if DEBUG
        Self.latest = self
        #endif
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

    #if DEBUG
    /// The one that was made last, for a test.
    public private(set) static weak var latest: MirrorPeer?
    #endif

    #if DEBUG
    /// What has gone out, for a test.
    public func counts() async -> [String: Double] { await connection.counts().merging(feed.counts) { $1 } }
    #endif

    public func close() {
        beat?.invalidate()
        feed.whenResized(nil)
        connection.close()
    }
}
