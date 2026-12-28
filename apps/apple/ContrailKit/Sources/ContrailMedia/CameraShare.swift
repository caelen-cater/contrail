#if os(iOS)
import AVFoundation
import ContrailKit
import SwiftUI

/// The camera of this device as live pictures, which stand upright however it is held. Nobody is asked for the microphone.
@MainActor @Observable
public final class CameraShare {
    @ObservationIgnored public let feed = MirrorFeed(isScreen: false)
    public private(set) var isOn = false
    public private(set) var isFront = false
    /// Whether there is a camera on the other side as well.
    public var canTurn: Bool { Self.camera(.front) != nil && Self.camera(.back) != nil }

    @ObservationIgnored fileprivate let session = AVCaptureSession()
    @ObservationIgnored private let output = AVCaptureVideoDataOutput(), eyes = Eyes()
    @ObservationIgnored private let queue = DispatchQueue(label: "sh.contrail.camera", qos: .userInteractive)
    @ObservationIgnored private var level: AVCaptureDevice.RotationCoordinator?, watch: NSKeyValueObservation?

    public init() { eyes.feed = feed }

    private static func camera(_ side: AVCaptureDevice.Position) -> AVCaptureDevice? { AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: side) }

    /// Asks for the camera when that has not been done yet.
    public static func allow() async throws {
        guard await AVCaptureDevice.requestAccess(for: .video) else { throw ShareFailure(.cameraBlocked) }
    }

    public func start() async throws {
        try await Self.allow()
        guard Self.camera(isFront ? .front : .back) ?? Self.camera(.front) != nil else { throw ShareFailure(.cameraFailed, detail: "there is no camera") }
        if Self.camera(.back) == nil { isFront = true }
        session.beginConfiguration()
        session.sessionPreset = session.canSetSessionPreset(.hd1920x1080) ? .hd1920x1080 : .high
        // On an iPad the app may stand beside another one.
        if session.isMultitaskingCameraAccessSupported { session.isMultitaskingCameraAccessEnabled = true }
        // Another app may be playing something, and goes on.
        session.automaticallyConfiguresApplicationAudioSession = false
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(eyes, queue: queue)
        if session.outputs.isEmpty, session.canAddOutput(output) { session.addOutput(output) }
        let isUsed = use(isFront ? .front : .back)
        session.commitConfiguration()
        guard isUsed else { throw ShareFailure(.cameraFailed) }
        run(true)
        isOn = true
    }

    public func turn() {
        isFront.toggle()
        session.beginConfiguration()
        _ = use(isFront ? .front : .back)
        session.commitConfiguration()
    }

    public func stop() {
        guard isOn else { return }
        isOn = false
        watch = nil
        level = nil
        feed.clear()
        run(false)
    }

    private func use(_ side: AVCaptureDevice.Position) -> Bool {
        for input in session.inputs { session.removeInput(input) }
        guard let camera = Self.camera(side), let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else { return false }
        session.addInput(input)
        // The system knows which way is up.
        let level = AVCaptureDevice.RotationCoordinator(device: camera, previewLayer: nil)
        self.level = level
        watch = level.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.initial, .new]) { [weak self] _, change in
            guard let angle = change.newValue else { return }
            Task { @MainActor in self?.stand(angle) }
        }
        return true
    }

    private func stand(_ angle: CGFloat) {
        guard let connection = output.connection(with: .video), connection.isVideoRotationAngleSupported(angle) else { return }
        connection.videoRotationAngle = angle
        // People on the display see the room as it is. Only the picture on this device is a mirror.
        if connection.isVideoMirroringSupported {
            connection.automaticallyAdjustsVideoMirroring = false
            connection.isVideoMirrored = false
        }
    }

    /// Starting takes a moment, and may not hold up the picture.
    private func run(_ isOn: Bool) {
        nonisolated(unsafe) let session = session
        queue.async { if isOn { session.startRunning() } else { session.stopRunning() } }
    }
}

private final class Eyes: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    var feed: MirrorFeed?
    func captureOutput(_: AVCaptureOutput, didOutput sample: CMSampleBuffer, from _: AVCaptureConnection) {
        if let buffer = sample.imageBuffer { feed?.put(buffer, at: sample.presentationTimeStamp) }
    }
}

/// What the camera sees, over the whole view.
public struct CameraPreview: UIViewRepresentable {
    private let session: AVCaptureSession, side: Int
    public init(_ camera: CameraShare) { (session, side) = (camera.session, camera.isFront ? 1 : 0) }
    public init(_ session: AVCaptureSession) { (self.session, side) = (session, 0) }

    public func makeUIView(context: Context) -> Glass {
        let glass = Glass()
        glass.preview.videoGravity = .resizeAspectFill
        glass.preview.session = session
        return glass
    }
    public func updateUIView(_ glass: Glass, context: Context) { glass.look() }

    public final class Glass: UIView {
        override public class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        public var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }

        private var level: AVCaptureDevice.RotationCoordinator?, watch: NSKeyValueObservation?

        /// Keeps the picture upright, whatever camera it is and however the device is held.
        func look() {
            guard let camera = (preview.session?.inputs.first as? AVCaptureDeviceInput)?.device, camera != level?.device else { return }
            let level = AVCaptureDevice.RotationCoordinator(device: camera, previewLayer: preview)
            self.level = level
            watch = level.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] _, change in
                guard let angle = change.newValue else { return }
                Task { @MainActor in
                    guard let connection = self?.preview.connection, connection.isVideoRotationAngleSupported(angle) else { return }
                    connection.videoRotationAngle = angle
                }
            }
        }
    }
}
#endif
