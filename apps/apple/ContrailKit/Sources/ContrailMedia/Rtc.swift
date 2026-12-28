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

    static let noConstraints = LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)

    static func connection(_ servers: [IceServer], _ delegate: any LKRTCPeerConnectionDelegate) throws -> LKRTCPeerConnection {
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
