import ContrailKit
import ContrailMedia
import ImageIO
import ReplayKit

/// Sends the screen of an iPhone or iPad before iOS 27. The system runs this as a process of its own, with about 50 MB of
/// memory. It has the keys of the app, and its own way to the display that the app has left for it (`SenderModel.lend`).
final class SampleHandler: RPBroadcastSampleHandler, @unchecked Sendable {
    private let feed = MirrorFeed(hasSound: true)
    @MainActor private var sender: SenderModel?
    @MainActor private var network: NetworkWatch?
    @MainActor private var isOver = false

    override func broadcastStarted(withSetupInfo _: [String: NSObject]?) { Task { @MainActor in await begin() } }

    override func broadcastFinished() {
        // The system ends the process as soon as this returns, and the goodbye has to go out first.
        if Thread.isMainThread { MainActor.assumeIsolated { leave() } } else { DispatchQueue.main.sync { leave() } }
        Thread.sleep(forTimeInterval: 0.3)
    }

    override func processSampleBuffer(_ sample: CMSampleBuffer, with type: RPSampleBufferType) {
        switch type {
        case .video:
            guard sample.isValid, let buffer = sample.imageBuffer else { return }
            let note = CMGetAttachment(sample, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber
            feed.put(buffer, at: sample.presentationTimeStamp, orientation: note.flatMap { CGImagePropertyOrientation(rawValue: $0.uint32Value) } ?? .up)
        case .audioApp: feed.sound?.put(sample)
        // Nobody has asked for the microphone.
        default: break
        }
    }

    @MainActor
    private func begin() async {
        let sender = SenderModel(profile: Vaults.profile(part: "ios"), vault: Vaults.shared, drawer: Drawer(nil)) { URLSessionWire() }
        self.sender = sender
        network = NetworkWatch { [weak sender] in if $0 { sender?.display?.hurry() } }
        let replaces = await sender.openLent()
        guard let link = sender.display else { return end(sender.failure ?? ShareFailure(.noDisplay)) }
        link.castEnded = { [weak self] how in
            if case .failed(let failure) = how { self?.end(failure) } else { self?.end(nil) }
        }
        do {
            // Only what the person has seen and agreed to replace gives way. Anything else that is on by now stays.
            try await link.mirror(takeover: replaces) { [feed] in try MirrorPeer(feed, servers: $0, capabilities: $1) }
        } catch { end(.from(error)) }
    }

    /// The system shows why, in a sentence of its own that ends with this.
    @MainActor
    private func end(_ failure: ShareFailure?) {
        guard !isOver else { return }
        let why = Words.ending(failure.map { sender?.why($0) ?? $0 }, display: sender?.display?.name, device: UIDevice.current.model)
        leave()
        finishBroadcastWithError(NSError(domain: "sh.contrail", code: 1, userInfo: [NSLocalizedFailureReasonErrorKey: why]))
    }

    @MainActor
    private func leave() {
        isOver = true
        feed.clear()
        sender?.leave()
    }
}
