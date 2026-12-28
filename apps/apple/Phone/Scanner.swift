import AVFoundation
import ContrailKit
import ContrailLook
import ContrailMedia
import SwiftUI

/// Looks for the QR code of a display.
@MainActor @Observable
final class Scanner {
    /// Why nothing can be seen.
    private(set) var failure: ShareFailure?
    private(set) var isOn = false
    let session = AVCaptureSession()
    private let eyes = CodeEyes(), queue = DispatchQueue(label: "sh.contrail.scan")

    /// - Parameter found: told once, with the link of a display.
    func start(_ found: @escaping @MainActor (String) -> Void) async {
        failure = nil
        do { try await CameraShare.allow() } catch { return failure = .from(error) }
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera) else { return failure = ShareFailure(.cameraFailed) }
        eyes.found = { [weak self] link in
            guard let self, isOn else { return }
            stop()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            found(link)
        }
        if session.inputs.isEmpty {
            session.beginConfiguration()
            if session.canAddInput(input) { session.addInput(input) }
            if session.isMultitaskingCameraAccessSupported { session.isMultitaskingCameraAccessEnabled = true }
            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(eyes, queue: .main)
                output.metadataObjectTypes = output.availableMetadataObjectTypes.filter { $0 == .qr }
            }
            session.commitConfiguration()
            // A code across the room is small. Twice as near is still sharp, and the whole card fits.
            if (try? camera.lockForConfiguration()) != nil {
                camera.videoZoomFactor = min(1.5, camera.activeFormat.videoMaxZoomFactor)
                if camera.isAutoFocusRangeRestrictionSupported { camera.autoFocusRangeRestriction = .none }
                camera.unlockForConfiguration()
            }
        }
        isOn = true
        run(true)
    }

    func stop() {
        isOn = false
        run(false)
    }

    private func run(_ isOn: Bool) {
        nonisolated(unsafe) let session = session
        queue.async { if isOn { session.startRunning() } else { session.stopRunning() } }
    }
}

@MainActor
private final class CodeEyes: NSObject, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
    var found: ((String) -> Void)?
    func metadataOutput(_: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from _: AVCaptureConnection) {
        // Other codes on the wall are none of our business.
        let codes = objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
        if let link = codes.lazy.compactMap(Address.link).first { found?(link) }
    }
}

/// What the camera sees, with a window that says where the code belongs.
struct ScannerView: View {
    let pocket: Pocket

    var body: some View {
        GeometryReader { box in
            let isAcross = box.size.width > box.size.height, side = min(box.size.width * (isAcross ? 0.36 : 0.66), box.size.height * 0.5, 340)
            let middle = CGPoint(x: isAcross ? box.size.width * (box.size.height < 480 ? 0.24 : 0.36) : box.size.width / 2, y: isAcross ? box.size.height * 0.5 : box.size.height * 0.36)
            ZStack {
                if !pocket.isStill { Color.black }
                if pocket.scanner.isOn { CameraPreview(pocket.scanner.session).transition(.opacity) }
                Window(side: side, middle: middle).fill(.black.opacity(0.46), style: FillStyle(eoFill: true))
                Corners().stroke(.white, style: StrokeStyle(lineWidth: 4, lineCap: .round)).frame(width: side, height: side).position(middle)
            }
        }
        .animation(.easeOut(duration: 0.3), value: pocket.scanner.isOn)
        .task { if !pocket.isStill { await pocket.scanner.start { pocket.open(link: $0) } } }
        .onDisappear { pocket.scanner.stop() }
        .accessibilityHidden(true)
    }

    private struct Window: Shape {
        let side: CGFloat, middle: CGPoint
        func path(in rect: CGRect) -> Path {
            var path = Path(rect)
            path.addRoundedRect(in: CGRect(x: middle.x - side / 2, y: middle.y - side / 2, width: side, height: side), cornerSize: CGSize(width: 34, height: 34), style: .continuous)
            return path
        }
    }

    /// The four corners of the window. Each is a quarter turn with a short straight end on either side.
    private struct Corners: Shape {
        func path(in rect: CGRect) -> Path {
            let round: CGFloat = 32, reach: CGFloat = 52
            var path = Path()
            for i in 0..<4 {
                var corner = Path()
                corner.move(to: CGPoint(x: -rect.width / 2, y: -rect.height / 2 + reach))
                corner.addLine(to: CGPoint(x: -rect.width / 2, y: -rect.height / 2 + round))
                corner.addArc(tangent1End: CGPoint(x: -rect.width / 2, y: -rect.height / 2), tangent2End: CGPoint(x: -rect.width / 2 + round, y: -rect.height / 2), radius: round)
                corner.addLine(to: CGPoint(x: -rect.width / 2 + reach, y: -rect.height / 2))
                path.addPath(corner, transform: CGAffineTransform(translationX: rect.midX, y: rect.midY).rotated(by: CGFloat(i) * .pi / 2))
            }
            return path
        }
    }
}

struct ScanCard: View {
    let pocket: Pocket
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let failure = pocket.scanner.failure {
                let said = Words.explain(failure, display: nil, device: Pocket.device)
                Heading(said.title, said.body)
                VStack(spacing: 10) {
                    if failure.reason == .cameraBlocked {
                        Button("Open Settings") { if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) } }.buttonStyle(BroadStyle(.main))
                    }
                    type
                }
                .padding(.horizontal, margin).padding(.top, 20)
            } else {
                Heading("Scan the display", "Its code is on a card, low on the right.")
                type.padding(.horizontal, margin).padding(.top, 20)
            }
        }
        .padding(.bottom, margin)
    }

    private var type: some View { Button("Type the code") { pocket.type() }.buttonStyle(BroadStyle(.quiet, icon: .keys)) }
}
