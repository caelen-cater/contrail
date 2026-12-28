import ReplayKit
import SwiftUI

/// The system's own button for sending the screen, with nothing to be seen of it. Only a press on it opens the system's
/// question, and a program cannot make one.
struct BroadcastButton: UIViewRepresentable {
    /// Told as soon as somebody touches it, before the question.
    let pressed: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView()
        picker.preferredExtension = Bundle.main.bundleIdentifier.map { "\($0).broadcast" }
        picker.showsMicrophoneButton = false
        picker.backgroundColor = .clear
        for case let button as UIButton in picker.subviews {
            button.setImage(nil, for: .normal)
            button.setImage(nil, for: .highlighted)
            button.tintColor = .clear
            button.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                button.leadingAnchor.constraint(equalTo: picker.leadingAnchor), button.trailingAnchor.constraint(equalTo: picker.trailingAnchor),
                button.topAnchor.constraint(equalTo: picker.topAnchor), button.bottomAnchor.constraint(equalTo: picker.bottomAnchor),
            ])
            button.addTarget(context.coordinator, action: #selector(Coordinator.touched), for: .touchDown)
            button.accessibilityLabel = "Share this screen"
        }
        return picker
    }

    func updateUIView(_: RPSystemBroadcastPickerView, context: Context) { context.coordinator.pressed = pressed }

    @MainActor
    final class Coordinator: NSObject {
        var pressed: (() -> Void)?
        @objc func touched() { pressed?() }
    }
}
