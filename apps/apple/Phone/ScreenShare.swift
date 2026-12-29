import ContrailKit
import ContrailMedia
import Foundation
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
#endif

/// The screen of this device as live pictures, chosen in the system's own picker.
@MainActor
protocol ScreenSource: AnyObject {
    var feed: MirrorFeed { get }
    /// Told when the person has stopped it from outside the app.
    var stopped: (() -> Void)? { get set }
    /// Lets the person choose. `false` when they chose nothing.
    func choose() async throws -> Bool
    func stop()
}

@MainActor
enum ScreenSources {
    /// From iOS 27 an app can do this itself. Before that, the extension in Broadcast does it, and there is nothing here.
    static var best: (any ScreenSource)? {
        #if canImport(ScreenCaptureKit)
        if #available(iOS 27, *), SCContentSharingPicker.shared.isAvailable { return ScreenShare() }
        #endif
        return nil
    }
}

#if canImport(ScreenCaptureKit)
@available(iOS 27, *)
@MainActor
private final class ScreenShare: ScreenSource {
    let feed = MirrorFeed(hasSound: true)
    var stopped: (() -> Void)?

    private var stream: SCStream?
    private var ears: Ears?
    private var choice: CheckedContinuation<SCContentFilter?, any Error>?

    /// The longest side of the picture. A display shows a phone that stands upright no higher than itself.
    private static let most = 1_920.0

    func choose() async throws -> Bool {
        stop()
        let picker = SCContentSharingPicker.shared, ears = Ears(self)
        self.ears = ears
        picker.add(ears)
        picker.isActive = true
        let filter: SCContentFilter? = try await withCheckedThrowingContinuation { continuation in
            choice = continuation
            picker.present()
        }
        guard let filter else {
            stop()
            return false
        }
        try await start(filter)
        return true
    }

    private func start(_ filter: SCContentFilter) async throws {
        guard let ears else { return }
        let settings = SCStreamConfiguration(), points = filter.contentRect.size, scale = Double(filter.pointPixelScale)
        let width = max(2, points.width * scale), height = max(2, points.height * scale), fit = min(1, Self.most / max(width, height))
        settings.width = Int(width * fit / 2) * 2
        settings.height = Int(height * fit / 2) * 2
        settings.capturesAudio = true
        settings.sampleRate = 48_000
        settings.channelCount = 2
        settings.excludesCurrentProcessAudio = true
        let stream = SCStream(filter: filter, configuration: settings, delegate: ears)
        ears.feed = feed
        do {
            try stream.addStreamOutput(ears, type: .screen, sampleHandlerQueue: DispatchQueue(label: "sh.contrail.screen", qos: .userInteractive))
            try stream.addStreamOutput(ears, type: .audio, sampleHandlerQueue: DispatchQueue(label: "sh.contrail.sound", qos: .userInteractive))
            try await stream.startCapture()
        } catch {
            stop()
            throw ShareFailure((error as? SCStreamError)?.code == .userDeclined ? .cancelled : .screenFailed, detail: "\(error)")
        }
        self.stream = stream
    }

    func stop() {
        choice?.resume(returning: nil)
        choice = nil
        let picker = SCContentSharingPicker.shared
        if let ears { picker.remove(ears) }
        ears = nil
        picker.isActive = false
        feed.clear()
        if let stream { Task { try? await stream.stopCapture() } }
        stream = nil
    }

    fileprivate func chose(_ filter: SCContentFilter?) {
        // The picker made it for us, and nobody else has it.
        nonisolated(unsafe) let filter = filter
        choice?.resume(returning: filter)
        choice = nil
    }

    fileprivate func failed(_ error: any Error) {
        choice?.resume(throwing: ShareFailure(.screenFailed, detail: "\(error)"))
        choice = nil
    }

    fileprivate func ended() {
        guard stream != nil else { return }
        stop()
        stopped?()
    }
}

/// Hears the picker and the stream, each on a queue of the system's own.
@available(iOS 27, *)
private final class Ears: NSObject, SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput, @unchecked Sendable {
    weak var share: ScreenShare?
    var feed: MirrorFeed?
    init(_ share: ScreenShare) { self.share = share }

    private func tell(_ news: @escaping @MainActor (ScreenShare) -> Void) {
        DispatchQueue.main.async { MainActor.assumeIsolated { if let share = self.share { news(share) } } }
    }

    func contentSharingPicker(_: SCContentSharingPicker, didCancelFor _: SCStream?) { tell { $0.chose(nil) } }
    func contentSharingPicker(_: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for _: SCStream?) {
        nonisolated(unsafe) let filter = filter
        tell { $0.chose(filter) }
    }
    func contentSharingPickerStartDidFailWithError(_ error: any Error) { tell { $0.failed(error) } }
    func stream(_: SCStream, didStopWithError _: any Error) { tell { $0.ended() } }

    func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        if type == .audio { feed?.sound?.put(sample) }
        guard type == .screen, sample.isValid, let buffer = sample.imageBuffer,
              let notes = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let status = notes[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        // Where the screen has another shape than the picture, the rest of the picture is black.
        let scale = notes[.scaleFactor] as? Double ?? 1
        let part = (notes[.contentRect] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) }.map {
            CGRect(x: $0.minX * scale, y: $0.minY * scale, width: $0.width * scale, height: $0.height * scale)
        }
        let orientation = (notes[.videoOrientation] as? UInt32).flatMap(CGImagePropertyOrientation.init) ?? .up
        feed?.put(buffer, at: sample.presentationTimeStamp, crop: part, orientation: orientation)
    }
}
#endif

#if DEBUG
/// A made-up screen for tests.
@MainActor
final class PatternScreen: ScreenSource {
    let feed = MirrorFeed(hasSound: true)
    var stopped: (() -> Void)?
    private let picture = TestPicture()

    func choose() async throws -> Bool {
        // A display on Linux reads the time in it only when the picture has its own shape.
        let isWide = ProcessInfo.processInfo.environment["CONTRAIL_PATTERN"] == "wide"
        picture.start(into: feed, width: isWide ? 1_280 : 590, height: isWide ? 720 : 1_280)
        return true
    }
    func stop() {
        picture.stop()
        feed.clear()
    }
}
#endif
