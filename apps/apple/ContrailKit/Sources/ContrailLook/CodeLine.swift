#if os(iOS)
import ContrailKit
import SwiftUI
import UIKit

/// A code while it is typed, as the display shows it: large capitals in two groups, a trail between them, and a line that
/// they stand on. While the display is being found the line is the trail of that way.
public struct CodeLine: View {
    private let code: TypedCode, size: CGFloat, ink: Color, isBusy: Bool, takesKeys: Bool
    private let edit: (String) -> String, go: () -> Void
    @State private var isBlinking = false

    /// - Parameters:
    ///   - edit: told what the field would hold, and says what it holds instead.
    ///   - go: the return key.
    public init(_ code: TypedCode, size: CGFloat, ink: Color, isBusy: Bool, takesKeys: Bool, edit: @escaping (String) -> String, go: @escaping () -> Void) {
        (self.code, self.size, self.ink, self.isBusy, self.takesKeys, self.edit, self.go) = (code, size, ink, isBusy, takesKeys, edit, go)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            GeometryReader { box in
                HStack(alignment: .lastTextBaseline, spacing: size * 0.07) {
                    if !code.groups.isEmpty { CodeText(code.groups, size: size, room: box.size.width - size * 0.14) }
                    if !isBusy {
                        Capsule().frame(width: max(2.5, size * 0.05), height: size * Mona.capital * 1.16).alignmentGuide(.lastTextBaseline) { $0.height - size * Mona.capital * 0.08 }
                            .opacity(isBlinking ? 0 : 1).animation(.linear(duration: 0.12).delay(0.45).repeatForever(autoreverses: true), value: isBlinking)
                            .onAppear { isBlinking = takesKeys }
                    }
                }
                .frame(maxHeight: .infinity, alignment: .center)
            }
            .frame(height: size * 1.3)
            .overlay {
                UnseenField(text: code.shown, keyboard: .asciiCapable, label: "Code on the display", isActive: takesKeys && !isBusy, edit: edit, go: go)
            }
            if isBusy { Way(line: ink.opacity(0.34)).padding(.vertical, -3) } else { Capsule().frame(height: 2) }
        }
        .foregroundStyle(ink)
    }
}

/// A field that shows nothing itself: what is typed is drawn by whoever has it. The caret is always at the end.
public struct UnseenField: UIViewRepresentable {
    private let text: String, keyboard: UIKeyboardType, label: String, isActive: Bool
    private let edit: (String) -> String, go: () -> Void

    public init(text: String, keyboard: UIKeyboardType, label: String, isActive: Bool, edit: @escaping (String) -> String, go: @escaping () -> Void = {}) {
        (self.text, self.keyboard, self.label, self.isActive, self.edit, self.go) = (text, keyboard, label, isActive, edit, go)
    }

    public func makeCoordinator() -> Coordinator { Coordinator(self) }

    public func makeUIView(context: Context) -> UITextField {
        let field = Field()
        field.delegate = context.coordinator
        field.keyboardType = keyboard
        field.autocapitalizationType = .allCharacters
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.inlinePredictionType = .no
        field.returnKeyType = .go
        field.textColor = .clear
        field.tintColor = .clear
        field.font = .systemFont(ofSize: 20)
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    /// The keyboard goes when the field does.
    public static func dismantleUIView(_ field: UITextField, coordinator: Coordinator) {
        coordinator.isGone = true
        field.resignFirstResponder()
    }

    public func updateUIView(_ field: UITextField, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if field.text != text { field.text = text }
        field.accessibilityLabel = label
        field.accessibilityValue = text.map(String.init).joined(separator: " ")
        field.isUserInteractionEnabled = isActive
        // The field has no window yet while it is being made.
        if isActive != field.isFirstResponder {
            DispatchQueue.main.async { if isActive, !coordinator.isGone { field.becomeFirstResponder() } else { field.resignFirstResponder() } }
        }
    }

    @MainActor
    public final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: UnseenField, isGone = false
        init(_ parent: UnseenField) { self.parent = parent }

        public func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            let raw = ((field.text ?? "") as NSString).replacingCharacters(in: range, with: string)
            // At once, and not with the next picture: a fast typist is ahead of it.
            field.text = parent.edit(raw)
            return false
        }

        public func textFieldShouldReturn(_: UITextField) -> Bool {
            parent.go()
            return false
        }
    }

    private final class Field: UITextField {
        /// Once it is off the screen it cannot give the keyboard back any more, which then stays over whatever comes next.
        override func willMove(toWindow window: UIWindow?) {
            if window == nil { resignFirstResponder() }
            super.willMove(toWindow: window)
        }
        override func caretRect(for _: UITextPosition) -> CGRect { .zero }
        override func selectionRects(for _: UITextRange) -> [UITextSelectionRect] { [] }
        override func closestPosition(to _: CGPoint) -> UITextPosition? { endOfDocument }
        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool { action == #selector(paste(_:)) && super.canPerformAction(action, withSender: sender) }
    }
}
#endif
