import ContrailKit
import SwiftUI

/// The shared parts of the display (the prompt, the small code, a notice) are panes of smoked glass. They stand over
/// video, so their tint is opaque and nothing is blurred.
public enum Smoke {
    static let tint = Color(.sRGB, red: 14 / 255, green: 22 / 255, blue: 34 / 255)
    static let ink = Color(.sRGB, red: 244 / 255, green: 248 / 255, blue: 251 / 255)
    static let soft = ink.opacity(0.72), hair = ink.opacity(0.14)
    static let plate = Color(.sRGB, red: 226 / 255, green: 234 / 255, blue: 241 / 255)
}

extension View {
    /// Light falls on the pane from the upper left, and the edge that faces up catches it.
    public func smokedGlass(radius: CGFloat, vmin: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background {
            shape.fill(Smoke.tint)
                .overlay(shape.fill(LinearGradient(stops: [
                    .init(color: .white.opacity(0.1), location: 0), .init(color: .white.opacity(0.025), location: 0.26), .init(color: .white.opacity(0), location: 0.52),
                ], startPoint: .topLeading, endPoint: .bottomTrailing)))
                .overlay(shape.strokeBorder(
                    LinearGradient(colors: [.white.opacity(0.24), .white.opacity(0.09), .white.opacity(0.09)], startPoint: .top, endPoint: .bottom), lineWidth: max(0.5, 0.12 * vmin)
                ))
                .shadow(color: Color(.sRGB, red: 2 / 255, green: 6 / 255, blue: 12 / 255).opacity(0.42), radius: 2.5 * vmin, y: 1.6 * vmin)
        }
    }
}

/// The question about somebody new: who it is, what they want, and three answers, or the number that they have to type.
struct QuestionCard: View {
    let question: DisplayModel.Question
    let vmin: CGFloat
    let answer: (_ allow: Bool, _ remember: Bool) -> Void

    @FocusState private var focus: Int?
    @State private var since = Date()

    static let width: CGFloat = 104
    /// A press that was on its way to something else must not let anyone in.
    private static let tooSoon = 0.7

    private func choose(_ allow: Bool, _ remember: Bool) { if Date().timeIntervalSince(since) > Self.tooSoon { answer(allow, remember) } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 6 * vmin) {
                VStack(alignment: .leading, spacing: 0) {
                    Text((question.waiting > 0 ? "Someone new, and \(question.waiting) more waiting" : "Someone new").uppercased())
                        .mona(Mona(2.3 * vmin, weight: 640, width: 112, cut: 28, spacing: 0.1)).foregroundStyle(Smoke.soft).padding(.bottom, 1.5 * vmin)
                    Text(question.name).mona(Mona(6.8 * vmin, weight: 640, width: 112, cut: 72)).lineLimit(2).foregroundStyle(Smoke.ink).padding(.bottom, 0.3 * vmin)
                    Text("wants to share here").mona(Mona(4.6 * vmin, weight: 440, width: 104, cut: 44)).foregroundStyle(Smoke.ink.opacity(0.88))
                    if question.number != nil {
                        Text("Type this number on \(question.name) to let it in.").mona(Mona(3.4 * vmin, cut: 44)).foregroundStyle(Smoke.soft)
                            .fixedSize(horizontal: false, vertical: true).padding(.top, 2.2 * vmin)
                    }
                }
                if let number = question.number {
                    Spacer(minLength: 0)
                    Text(number).capitals(Mona(22 * vmin, weight: 640, width: 112, cut: 100, spacing: 0.03)).foregroundStyle(Smoke.ink)
                        .accessibilityLabel(number.map(String.init).joined(separator: " "))
                }
            }
            if question.number == nil {
                HStack(spacing: 2 * vmin) {
                    button("Allow", 0, isPrimary: true) { choose(true, true) }
                    button("Just this once", 1) { choose(true, false) }
                    button("Don’t allow", 2) { choose(false, false) }
                }
                .padding(.top, 3.6 * vmin)
            }
            TimeLeft(from: question.asked, until: question.until, vmin: vmin).padding(.top, 3.6 * vmin).padding(.bottom, 3.2 * vmin)
        }
        .padding(.horizontal, 5.6 * vmin).padding(.top, 4.4 * vmin)
        .frame(width: Self.width * vmin, alignment: .leading).fixedSize(horizontal: false, vertical: true)
        .smokedGlass(radius: 4.4 * vmin, vmin: vmin)
        #if os(tvOS)
        .focusSection()
        .onExitCommand { choose(false, false) }
        #endif
        .defaultFocus($focus, 0)
        .task {
            // The card is still on its way in, and what is not there yet cannot have the focus.
            for _ in 0..<10 where focus == nil {
                focus = 0
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
    }

    private func button(_ words: String, _ number: Int, isPrimary: Bool = false, _ act: @escaping () -> Void) -> some View {
        Button(words, action: act).buttonStyle(PillStyle(vmin: vmin, isPrimary: isPrimary, hasFocus: focus == number)).focused($focus, equals: number)
    }
}

/// A round button that a remote, a key or a pointer can reach. The one that has the focus wears a ring.
public struct PillStyle: ButtonStyle {
    let vmin: CGFloat, isPrimary: Bool, hasFocus: Bool
    /// - Parameter hasFocus: said from outside, because on a Mac everything in a window that has the focus believes to have it.
    public init(vmin: CGFloat, isPrimary: Bool = false, hasFocus: Bool) {
        self.vmin = vmin
        self.isPrimary = isPrimary
        self.hasFocus = hasFocus
    }

    public func makeBody(configuration: Configuration) -> some View { Pill(configuration: configuration, vmin: vmin, isPrimary: isPrimary, hasFocus: hasFocus) }

    private struct Pill: View {
        let configuration: Configuration, vmin: CGFloat, isPrimary: Bool, hasFocus: Bool
        #if os(tvOS)
        @Environment(\.isFocused) private var isFocused
        #else
        private var isFocused: Bool { hasFocus }
        #endif

        var body: some View {
            configuration.label.mona(Mona(4.3 * vmin, weight: 560, width: 104, cut: 44)).lineLimit(1)
                .padding(.horizontal, 3.8 * vmin).padding(.top, 1.5 * vmin).padding(.bottom, 1.6 * vmin)
                .foregroundStyle(isPrimary ? Tokens.Colour.textOnSignal : Smoke.ink)
                .background(isPrimary ? Tokens.Colour.signal : .white.opacity(isFocused ? 0.2 : 0.1), in: Capsule())
                .overlay { if !isPrimary { Capsule().strokeBorder(.white.opacity(0.14), lineWidth: max(0.5, 0.14 * vmin)) } }
                .overlay { Capsule().inset(by: -0.8 * vmin).strokeBorder(Smoke.ink, lineWidth: 0.5 * vmin).opacity(isFocused ? 1 : 0) }
                .scaleEffect(configuration.isPressed ? 0.97 : 1)
                .animation(.easeOut(duration: Tokens.Motion.quick), value: isFocused)
                .animation(.easeOut(duration: Tokens.Motion.quick), value: configuration.isPressed)
        }
    }
}

/// How long there is to answer: a trail that gets shorter, with the dot at its head.
private struct TimeLeft: View {
    let from: Date, until: Date, vmin: CGFloat

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.1)) { line in
            let left = max(0, min(1, until.timeIntervalSince(line.date) / max(1, until.timeIntervalSince(from))))
            GeometryReader { box in
                let head = 1.3 * vmin, reach = head + (box.size.width - head) * left
                Capsule().fill(Smoke.hair).frame(height: 0.2 * vmin).frame(maxHeight: .infinity)
                Capsule().fill(LinearGradient(colors: [Smoke.ink.opacity(0), Smoke.ink.opacity(0.78)], startPoint: .leading, endPoint: .trailing))
                    .frame(width: max(0, reach - head / 2), height: 0.36 * vmin).frame(maxHeight: .infinity)
                Circle().fill(Tokens.Colour.signal).frame(width: head, height: head).offset(x: reach - head)
            }
        }
        .frame(height: 1.3 * vmin).accessibilityHidden(true)
    }
}

/// What went wrong and what to do next, over whatever is on the display.
struct NoticeView: View {
    let text: String, vmin: CGFloat

    var body: some View {
        HStack(spacing: 1.8 * vmin) {
            Text("!").mona(Mona(2.7 * vmin, weight: 800, cut: 44)).foregroundStyle(Color(.sRGB, red: 0.17, green: 0.04, blue: 0.016))
                .frame(width: 4.1 * vmin, height: 4.1 * vmin).background(Color(.sRGB, red: 1, green: 0.478, blue: 0.361), in: Circle())
            Text(text).mona(Mona((text.count > 90 ? 3.2 : 3.6) * vmin, weight: 500, width: 104, cut: 44)).foregroundStyle(Smoke.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, 2.4 * vmin).padding(.trailing, 3.8 * vmin).padding(.vertical, 2 * vmin)
        .fixedSize(horizontal: false, vertical: true).smokedGlass(radius: 3.6 * vmin, vmin: vmin)
        // Outside of the glass, which is only as wide as what it says.
        .frame(maxWidth: 150 * vmin)
    }
}

/// The code while something is being cast, for whoever has just pressed a button.
struct CornerCode: View {
    let invitation: DisplayModel.Invitation, vmin: CGFloat
    @Environment(\.displayScale) private var scale
    @State private var matrix: QRMatrix?

    var body: some View {
        let em = 2 * vmin
        HStack(spacing: 1.3 * em) {
            if let matrix {
                // A code this small has no pixel to lose, so its modules stay squares.
                let m = max(2, (9.5 * em / CGFloat(matrix.size + 4) * scale).rounded()) / scale
                QRTrails(matrix, pixels: Int(m * scale)).fill(Color(FaceInk.dark), style: FillStyle(eoFill: true))
                    .frame(width: m * CGFloat(matrix.size), height: m * CGFloat(matrix.size)).padding(4 * m)
                    .background(Smoke.plate, in: RoundedRectangle(cornerRadius: 0.7 * em, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 0.8 * em) {
                Text("SHARE YOUR SCREEN").capitals(Mona(0.98 * em, weight: 640, width: 112, cut: 28, spacing: 0.1)).foregroundStyle(Smoke.soft)
                if let code = invitation.code { CodeText(code, size: 2.4 * em).foregroundStyle(Smoke.ink) }
                if let site = invitation.site { Text(site).capitals(Mona(1.6 * em, weight: 600, width: 112, cut: 44)).foregroundStyle(Smoke.ink) }
            }
        }
        .padding(.vertical, 0.8 * em).padding(.leading, 0.8 * em).padding(.trailing, 1.7 * em)
        .smokedGlass(radius: 1.9 * em, vmin: vmin)
        .onChange(of: invitation.link, initial: true) { _, link in matrix = link.flatMap(QRMatrix.init) }
    }
}
