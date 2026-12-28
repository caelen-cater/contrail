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
        look.baseBackgroundColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.125, green: 0.167, blue: 0.22, alpha: 1) : UIColor(red: 0.943, green: 0.947, blue: 0.951, alpha: 1) }
        look.baseForegroundColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.95, green: 0.97, blue: 0.98, alpha: 1) : UIColor(red: 0.047, green: 0.094, blue: 0.149, alpha: 1) }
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
