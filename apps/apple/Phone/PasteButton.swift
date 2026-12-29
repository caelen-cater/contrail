import ContrailLook
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The system's own button for pasting, so that nobody is asked whether this app may look at what was copied. It cannot take
/// our type, and it cannot be seen through.
struct PasteButton: UIViewRepresentable {
    let pasted: (String) -> Void

    func makeCoordinator() -> Taker { Taker() }

    func makeUIView(context: Context) -> UIPasteControl {
        let look = UIPasteControl.Configuration()
        look.cornerStyle = .capsule
        look.displayMode = .labelOnly
        look.baseBackgroundColor = UIColor(Paper.tintOnGround)
        look.baseForegroundColor = UIColor(Paper.ink)
        let control = UIPasteControl(configuration: look)
        control.target = context.coordinator
        return control
    }

    func updateUIView(_: UIPasteControl, context: Context) { context.coordinator.pasted = pasted }

    final class Taker: UIResponder {
        var pasted: ((String) -> Void)?
        override init() {
            super.init()
            pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.url.identifier, UTType.plainText.identifier])
        }

        override func paste(itemProviders: [NSItemProvider]) {
            guard let provider = itemProviders.first(where: { $0.canLoadObject(ofClass: String.self) }) ?? itemProviders.first else { return }
            _ = provider.loadObject(ofClass: String.self) { [weak self] text, _ in
                if let text { DispatchQueue.main.async { self?.pasted?(text) } }
            }
        }
    }
}
