import ContrailKit
import ContrailMedia
import CoreMedia
import ScreenCaptureKit

/// A display, a window or an app of this Mac, chosen in the system's own picker, as live pictures. The picker is also the
/// permission: nobody has to switch anything on in System Settings.
@MainActor @Observable
final class ScreenShare {
    let feed = MirrorFeed(hasSound: true)
    /// What is being shared, in a word.
    private(set) var what: String?
    /// The person has stopped it in the menu bar, or the window is gone.
    @ObservationIgnored var stopped: (() -> Void)?

    @ObservationIgnored private var stream: SCStream?
    @ObservationIgnored private var ears: Ears?
    @ObservationIgnored private var choice: CheckedContinuation<SCContentFilter?, any Error>?
    @ObservationIgnored private var painter: Timer?

    /// The largest picture that is worth sending, and how often.
    private static let most = (width: 1920.0, height: 1080.0), perSecond: CMTimeScale = 60

    /// Lets the person choose. `false` when they chose nothing.
    func choose() async throws -> Bool {
        stop()
        let picker = SCContentSharingPicker.shared
        var settings = SCContentSharingPickerConfiguration()
        settings.allowedPickerModes = [.singleDisplay, .singleWindow, .singleApplication]
        settings.excludedBundleIDs = [Bundle.main.bundleIdentifier].compactMap { $0 }
        picker.defaultConfiguration = settings
        picker.maximumStreamCount = 1
        let ears = Ears(self)
        self.ears = ears
        picker.add(ears)
        picker.isActive = true
        let filter: SCContentFilter? = try await withCheckedThrowingContinuation { continuation in
            choice?.resume(returning: nil)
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

    private func settings(_ filter: SCContentFilter) -> SCStreamConfiguration {
        let settings = SCStreamConfiguration(), points = filter.contentRect.size, scale = Double(filter.pointPixelScale)
        let width = max(2, points.width * scale), height = max(2, points.height * scale)
        let fit = min(1, Self.most.width / width, Self.most.height / height)
        // Video has colours for every other pixel only, so both sides are even.
        settings.width = Int(width * fit / 2) * 2
        settings.height = Int(height * fit / 2) * 2
        settings.minimumFrameInterval = CMTime(value: 1, timescale: Self.perSecond)
        settings.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        settings.colorMatrix = kCVImageBufferYCbCrMatrix_ITU_R_709_2
        settings.showsCursor = true
        settings.queueDepth = 4
        settings.capturesAudio = true
        settings.sampleRate = 48_000
        settings.channelCount = 2
        // Or a cast that this Mac shows as a display would come back to where it came from.
        settings.excludesCurrentProcessAudio = true
        return settings
    }

    private func start(_ filter: SCContentFilter) async throws {
        guard let ears else { return }
        let stream = SCStream(filter: filter, configuration: settings(filter), delegate: ears)
        ears.feed = feed
        do {
            try stream.addStreamOutput(ears, type: .screen, sampleHandlerQueue: DispatchQueue(label: "sh.contrail.screen", qos: .userInteractive))
            try stream.addStreamOutput(ears, type: .audio, sampleHandlerQueue: DispatchQueue(label: "sh.contrail.sound", qos: .userInteractive))
            try await stream.startCapture()
        } catch let error as SCStreamError where error.code == .userDeclined {
            throw ShareFailure(.screenBlocked, detail: "\(error)")
        } catch {
            throw ShareFailure(.screenFailed, detail: "\(error)")
        }
        self.stream = stream
        what = switch filter.style {
        case .window: "Your window"
        case .application: "Your app"
        default: "Your screen"
        }
    }

    func stop() {
        painter?.invalidate()
        painter = nil
        choice?.resume(returning: nil)
        choice = nil
        what = nil
        let picker = SCContentSharingPicker.shared
        if let ears { picker.remove(ears) }
        ears = nil
        picker.isActive = false
        feed.clear()
        if let stream { Task { try? await stream.stopCapture() } }
        stream = nil
    }

    fileprivate func chose(_ filter: SCContentFilter?, for stream: SCStream?) {
        // The picker made it for us, and nobody else has it.
        nonisolated(unsafe) let filter = filter
        if let choice {
            self.choice = nil
            return choice.resume(returning: filter)
        }
        // Another window, picked in the menu bar while something is being shared.
        guard let filter, let stream = self.stream else { return }
        nonisolated(unsafe) let wanted = filter, settings = settings(filter)
        Task {
            try? await stream.updateContentFilter(wanted)
            try? await stream.updateConfiguration(settings)
        }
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

    #if DEBUG
    /// A picture that moves, where no screen can be captured.
    func pattern() {
        stop()
        what = "A test picture"
        // Only the timer has it.
        nonisolated(unsafe) var tick = 0
        painter = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [feed] _ in
            var made: CVPixelBuffer?
            CVPixelBufferCreate(nil, 1280, 720, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &made)
            guard let buffer = made else { return }
            CVPixelBufferLockBaseAddress(buffer, [])
            let context = CGContext(
                data: CVPixelBufferGetBaseAddress(buffer), width: 1280, height: 720, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            )
            for column in 0..<8 {
                context?.setFillColor(CGColor(red: column & 4 == 0 ? 0.1 : 0.9, green: column & 2 == 0 ? 0.2 : 0.8, blue: column & 1 == 0 ? 0.3 : 0.9, alpha: 1))
                context?.fill([CGRect(x: column * 160, y: 0, width: 160, height: 720)])
            }
            context?.setFillColor(.white)
            context?.fillEllipse(in: CGRect(x: tick * 6 % 1280 - 60, y: 300, width: 120, height: 120))
            CVPixelBufferUnlockBaseAddress(buffer, [])
            tick += 1
            feed.put(buffer)
            if tick % 3 == 0 { feed.sound?.hum(from: tick / 3) }
        }
    }
    #endif
}

/// Hears the picker and the stream, each on a queue of the system's own.
private final class Ears: NSObject, SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput, @unchecked Sendable {
    weak var share: ScreenShare?
    var feed: MirrorFeed?
    init(_ share: ScreenShare) { self.share = share }

    private func tell(_ news: @escaping @MainActor (ScreenShare) -> Void) {
        DispatchQueue.main.async { MainActor.assumeIsolated { if let share = self.share { news(share) } } }
    }

    func contentSharingPicker(_: SCContentSharingPicker, didCancelFor stream: SCStream?) { if stream == nil { tell { $0.chose(nil, for: nil) } } }
    func contentSharingPicker(_: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        nonisolated(unsafe) let (filter, stream) = (filter, stream)
        tell { $0.chose(filter, for: stream) }
    }
    func contentSharingPickerStartDidFailWithError(_ error: any Error) { tell { $0.failed(error) } }
    func stream(_: SCStream, didStopWithError _: any Error) { tell { $0.ended() } }

    func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        if type == .audio { feed?.sound?.put(sample) }
        guard type == .screen, sample.isValid, let buffer = sample.imageBuffer,
              let notes = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = notes.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue else { return }
        feed?.put(buffer, at: sample.presentationTimeStamp)
    }
}
