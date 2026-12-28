import ContrailKit
import ContrailMedia
import ImageIO
import ReplayKit

/// Sends the screen of an iPhone or iPad before iOS 27. The system runs this as a process of its own, with about 50 MB of
/// memory. It has the keys of the app, and its own way to the display that the app has left for it (`SenderModel.lend`).
final class SampleHandler: RPBroadcastSampleHandler, @unchecked Sendable {
    private let feed = MirrorFeed(hasSound: true)
    @MainActor private var sender: SenderModel?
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
        await sender.openLent()
        guard let link = sender.display else { return end(sender.failure ?? ShareFailure(.forgotten)) }
        link.castEnded = { [weak self] how in
            if case .failed(let failure) = how { self?.end(failure) } else { self?.end(nil) }
        }
        do {
            do { try await mirror(link, nil) } catch let failure as ShareFailure where failure.reason == .busy {
                // The app has shown what is on, and the person has gone on.
                try await mirror(link, failure.sid)
            }
        } catch { end(.from(error)) }
    }

    @MainActor
    private func mirror(_ link: DisplayLink, _ takeover: String?) async throws {
        try await link.mirror(takeover: takeover) { [feed] in try MirrorPeer(feed, servers: $0, capabilities: $1) }
    }

    /// The system shows why, in a sentence of its own that ends with this.
    @MainActor
    private func end(_ failure: ShareFailure?) {
        guard !isOver else { return }
        let display = sender?.display?.name, said = failure.map { Words.explain($0, display: display, device: UIDevice.current.model) }
        leave()
        finishBroadcastWithError(NSError(domain: "sh.contrail", code: 1, userInfo: [
            NSLocalizedFailureReasonErrorKey: said.map { "\($0.title). \($0.body)" } ?? "Your screen is no longer on \(display ?? "the display").",
        ]))
    }

    @MainActor
    private func leave() {
        isOver = true
        feed.clear()
        sender?.leave()
    }
}
