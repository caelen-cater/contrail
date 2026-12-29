import AVFoundation
import ContrailCore
import ContrailKit
@preconcurrency import LiveKitWebRTC

/// What every connection needs, made once.
enum Rtc {
    nonisolated(unsafe) static let factory: LKRTCPeerConnectionFactory = {
        LKRTCInitializeSSL()
        #if !os(macOS)
        // A display only plays. Without this, WebRTC would set the device up for a telephone call.
        let sound = LKRTCAudioSessionConfiguration.webRTC()
        sound.category = AVAudioSession.Category.playback.rawValue
        sound.mode = AVAudioSession.Mode.moviePlayback.rawValue
        sound.categoryOptions = []
        LKRTCAudioSessionConfiguration.setWebRTC(sound)
        #endif
        return LKRTCPeerConnectionFactory(
            audioDeviceModuleType: .audioEngine, bypassVoiceProcessing: true,
            encoderFactory: LKRTCDefaultVideoEncoderFactory(), decoderFactory: LKRTCDefaultVideoDecoderFactory(),
            audioProcessingModule: nil
        )
    }()

    /// For what is sent from here. Its sound comes from `MirrorSound`, and it plays none.
    nonisolated(unsafe) static let sending: LKRTCPeerConnectionFactory = {
        LKRTCInitializeSSL()
        let factory = LKRTCPeerConnectionFactory(
            audioDeviceModuleType: .audioEngine, bypassVoiceProcessing: true,
            encoderFactory: LKRTCDefaultVideoEncoderFactory(), decoderFactory: LKRTCDefaultVideoDecoderFactory(),
            audioProcessingModule: nil
        )
        // An engine without a device, which only does what it is told.
        _ = factory.audioDeviceModule.setManualRenderingMode(true)
        factory.audioDeviceModule.observer = MirrorSound.shared
        return factory
    }()

    nonisolated(unsafe) static let noConstraints = LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)

    static func connection(
        _ servers: [IceServer], _ delegate: any LKRTCPeerConnectionDelegate, from factory: LKRTCPeerConnectionFactory = factory
    ) throws -> LKRTCPeerConnection {
        let settings = LKRTCConfiguration()
        settings.sdpSemantics = .unifiedPlan
        settings.bundlePolicy = .maxBundle
        settings.rtcpMuxPolicy = .require
        settings.continualGatheringPolicy = .gatherOnce
        settings.iceServers = servers.map {
            LKRTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential)
        }
        guard let connection = factory.peerConnection(with: settings, constraints: noConstraints, delegate: delegate)
        else { throw ShareFailure(.unexpected, detail: "no connection could be made") }
        return connection
    }
}

extension LKRTCPeerConnection {
    @MainActor
    func offer() async throws -> LKRTCSessionDescription {
        try await description { self.offer(for: Rtc.noConstraints, completionHandler: $0) }
    }

    @MainActor
    func answer() async throws -> LKRTCSessionDescription {
        try await description { self.answer(for: Rtc.noConstraints, completionHandler: $0) }
    }

    @MainActor
    private func description(
        _ ask: (@escaping @Sendable (LKRTCSessionDescription?, (any Error)?) -> Void) -> Void
    ) async throws -> LKRTCSessionDescription {
        try await withCheckedThrowingContinuation { continuation in
            ask { description, error in
                nonisolated(unsafe) let description = description
                if let description { continuation.resume(returning: description) }
                else { continuation.resume(throwing: error ?? ShareFailure(.unexpected, detail: "no description")) }
            }
        }
    }

    @MainActor
    func use(local description: LKRTCSessionDescription) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            setLocalDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    @MainActor
    func use(remote description: LKRTCSessionDescription) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            setRemoteDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    /// What WebRTC has counted of the pictures and the sound that come in or go out, for a test.
    @MainActor
    func counts() async -> [String: Double] {
        await withCheckedContinuation { continuation in
            statistics { report in
                var counts: [String: Double] = [:]
                for one in report.statistics.values where one.values["kind"] as? String == "audio" {
                    for name in ["totalAudioEnergy", "packetsReceived", "packetsSent", "totalSamplesReceived"] {
                        if let count = one.values[name] as? NSNumber { counts["\(one.type).\(name)"] = count.doubleValue }
                    }
                }
                for one in report.statistics.values where one.values["kind"] as? String == "video" {
                    for name in ["framesPerSecond", "framesEncoded", "framesSent", "framesReceived", "framesDecoded", "framesDropped", "totalEncodeTime", "totalDecodeTime", "frameWidth"] {
                        if let count = one.values[name] as? NSNumber { counts["video.\(one.type).\(name)"] = count.doubleValue }
                    }
                }
                continuation.resume(returning: counts)
            }
        }
    }

    /// Whether the way that is in use leads through a server in between.
    @MainActor
    func usesServer() async -> Bool {
        await withCheckedContinuation { continuation in
            statistics { report in
                let all = report.statistics
                let pair = all.values.first { $0.type == "transport" }?.values["selectedCandidatePairId"] as? String
                let local = pair.flatMap { all[$0]?.values["localCandidateId"] as? String }
                continuation.resume(returning: local.flatMap { all[$0]?.values["candidateType"] as? String } == "relay")
            }
        }
    }
}

extension String {
    /// Adds settings to what a description says about a codec.
    func setting(_ codec: String, _ settings: String) -> String {
        let lines = components(separatedBy: "\r\n")
        let mine = Set(lines.compactMap { line -> String? in
            guard line.hasPrefix("a=rtpmap:"), line.uppercased().contains(" \(codec.uppercased())/") else { return nil }
            return line.dropFirst("a=rtpmap:".count).split(separator: " ").first.map(String.init)
        })
        return lines.map { line in
            guard line.hasPrefix("a=fmtp:"), let payload = line.dropFirst("a=fmtp:".count).split(separator: " ").first,
                  mine.contains(String(payload)) else { return line }
            return line + ";" + settings
        }.joined(separator: "\r\n")
    }
}

/// Brings the news of a connection from WebRTC's own threads to the main one.
final class ConnectionEars: NSObject, LKRTCPeerConnectionDelegate, @unchecked Sendable {
    // Set before the connection exists, and called on the main queue only.
    var changed: (@MainActor (PeerState) -> Void)?
    var found: (@MainActor (String, String?, Int32?) -> Void)?
    var got: (@MainActor (LKRTCMediaStreamTrack) -> Void)?
    var opened: (@MainActor (LKRTCDataChannel) -> Void)?

    private func tell(_ news: @escaping @MainActor (ConnectionEars) -> Void) {
        DispatchQueue.main.async { MainActor.assumeIsolated { news(self) } }
    }

    func peerConnection(_: LKRTCPeerConnection, didChange state: LKRTCPeerConnectionState) {
        let state: PeerState? = switch state {
        case .connecting: .connecting
        case .connected: .connected
        case .disconnected: .disconnected
        case .failed: .failed
        default: nil
        }
        if let state { tell { $0.changed?(state) } }
    }

    func peerConnection(_: LKRTCPeerConnection, didGenerate candidate: LKRTCIceCandidate) {
        let (sdp, mid, mline) = (candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex)
        tell { $0.found?(sdp, mid, mline) }
    }

    func peerConnection(_: LKRTCPeerConnection, didChange state: LKRTCIceGatheringState) {
        if state == .complete { tell { $0.found?("", nil, nil) } }
    }

    func peerConnection(_: LKRTCPeerConnection, didAdd receiver: LKRTCRtpReceiver, streams _: [LKRTCMediaStream]) {
        nonisolated(unsafe) let track = receiver.track
        tell { if let track { $0.got?(track) } }
    }

    func peerConnection(_: LKRTCPeerConnection, didOpen channel: LKRTCDataChannel) {
        nonisolated(unsafe) let channel = channel
        tell { $0.opened?(channel) }
    }

    func peerConnection(_: LKRTCPeerConnection, didChange _: LKRTCSignalingState) {}
    func peerConnection(_: LKRTCPeerConnection, didChange _: LKRTCIceConnectionState) {}
    func peerConnection(_: LKRTCPeerConnection, didAdd _: LKRTCMediaStream) {}
    func peerConnection(_: LKRTCPeerConnection, didRemove _: LKRTCMediaStream) {}
    func peerConnection(_: LKRTCPeerConnection, didRemove _: [LKRTCIceCandidate]) {}
    func peerConnectionShouldNegotiate(_: LKRTCPeerConnection) {}
}
