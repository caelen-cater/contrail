#if canImport(SwiftUI)
import SwiftUI

/// A sky over the whole of its place, and behind everything that is drawn on it. Before there is a picture, the colours of the
/// hour. A finished picture can be there all night: it goes along with the drift of whatever else stands still, a few points
/// every minute, to spare displays that burn in.
public struct SkyView: View {
    private let stage: SkyStage, drift: CGSize
    @Environment(\.displayScale) private var scale
    @Environment(\.scenePhase) private var phase

    public init(_ stage: SkyStage, drift: CGSize = .zero) {
        self.stage = stage
        self.drift = drift
    }

    public var body: some View {
        GeometryReader { box in
            ZStack {
                if let living = stage.living { Living(living: living).id(ObjectIdentifier(living)) }
                Finished(stage: stage, drift: drift).opacity(stage.isLiving ? 0 : 1)
                    .animation(.linear(duration: stage.isLiving ? SkyStage.over : SkyStage.back), value: stage.isLiving)
            }
            .frame(width: box.size.width, height: box.size.height)
            .onChange(of: [box.size.width, box.size.height, scale], initial: true) { _, now in stage.resize(width: now[0], height: now[1], scale: now[2]) }
        }
        .clipped().ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
        .onAppear { stage.show(true) }
        .onDisappear { stage.show(false) }
        #if os(macOS)
        // An app that is not in front can be in full view on a Mac, and one that is in front can be covered.
        .background { Sight { [stage] in stage.hold(!$0) } }
        #else
        .onChange(of: phase, initial: true) { _, phase in
            stage.front(phase != .background)
            stage.hold(phase == .inactive)
        }
        #endif
    }
}

/// The finished pictures, one over the other while the weather or the view changes.
private struct Finished: View {
    let stage: SkyStage, drift: CGSize
    @State private var before: SkyPicture?
    @State private var now: SkyPicture?
    @State private var coming = 1.0
    @State private var began = Date()

    /// Seconds in which one picture takes the place of another.
    private static let other = 6.0

    var body: some View {
        GeometryReader { box in
            ZStack {
                let look = stage.guess, foot = Color(.sRGB, red: look.ground.x, green: look.ground.y, blue: look.ground.z)
                LinearGradient(stops: [
                    .init(color: Color(.sRGB, red: look.top.x, green: look.top.y, blue: look.top.z), location: 0), .init(color: foot, location: 0.9),
                    .init(color: foot.mixed(0.55, look.ground), location: 0.9), .init(color: foot.mixed(0.55, look.ground), location: 1),
                ], startPoint: .top, endPoint: .bottom)
                if let before { layer(before, box.size) }
                if let now { layer(now, box.size).opacity(coming) }
            }
        }
        .onChange(of: stage.picture?.key, initial: true) { _, _ in take(stage.picture) }
    }

    private func layer(_ picture: SkyPicture, _ size: CGSize) -> some View {
        let more = 2 * SkyPicture.margin
        func whole(_ image: CGImage) -> some View {
            Image(decorative: image, scale: 1).resizable().interpolation(.high).frame(width: size.width + more, height: size.height + more).offset(drift).frame(width: size.width, height: size.height)
        }
        return whole(picture.image).overlay {
            let panes = stage.panes.filter(\.isGlass)
            if !panes.isEmpty { whole(picture.blurred).clipShape(Glazed(panes: panes)).transition(.opacity) }
        }
    }

    /// Another weather or another view comes in slowly. The same sky a minute later takes the place of the one before.
    private func take(_ next: SkyPicture?) {
        let last = now
        now = next
        guard let next else {
            before = nil
            return
        }
        // Where the first one takes its time, the colours of the hour have been seen, and it comes in over them.
        let isFirst = last == nil
        guard isFirst ? Date().timeIntervalSince(began) > 1.5 : last?.sort != next.sort else { return }
        before = last
        coming = 0
        withAnimation(.linear(duration: isFirst ? SkyStage.back : Self.other)) { coming = 1 } completion: { if now?.sort == next.sort { before = nil } }
    }

    private struct Glazed: Shape {
        let panes: [SkyPane]
        nonisolated func path(in _: CGRect) -> Path {
            Path { path in for pane in panes { path.addRoundedRect(in: pane.frame, cornerSize: CGSize(width: pane.radius, height: pane.radius), style: .continuous) } }
        }
    }
}

private extension Color {
    /// So much of a colour, and black.
    func mixed(_ part: Double, _ of: SIMD3<Double>) -> Color { Color(.sRGB, red: of.x * part, green: of.y * part, blue: of.z * part) }
}

#if canImport(UIKit)
private struct Living: UIViewRepresentable {
    let living: any LivingSky
    func makeUIView(context _: Context) -> UIView { living.view }
    func updateUIView(_: UIView, context _: Context) {}
}
#else
/// Says whether anything of a window can be seen.
private struct Sight: NSViewRepresentable {
    let changed: @MainActor (Bool) -> Void

    final class Eye: NSView {
        var changed: (@MainActor (Bool) -> Void)?
        private var watched: (any NSObjectProtocol)?
        override func viewDidMoveToWindow() {
            watched.map(NotificationCenter.default.removeObserver)
            watched = nil
            guard let window else { return }
            watched = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.look() }
            }
            look()
        }
        private func look() {
            // A window that has just been made says that it cannot be seen before it has ever been drawn.
            if let window, window.isVisible { changed?(window.occlusionState.contains(.visible)) }
        }
    }

    func makeNSView(context _: Context) -> Eye {
        let eye = Eye()
        eye.changed = changed
        return eye
    }
    func updateNSView(_: Eye, context _: Context) {}
}

private struct Living: NSViewRepresentable {
    let living: any LivingSky
    func makeNSView(context _: Context) -> NSView { living.view }
    func updateNSView(_: NSView, context _: Context) {}
}
#endif
#endif
