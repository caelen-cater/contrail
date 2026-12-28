import ContrailKit
import ContrailLook
import ContrailMedia
import SwiftUI

/// This Mac as a display: the home screen with its code, and whatever is cast to it.
struct DisplayWindow: View {
    static let id = "display"
    let desk: Desk
    @State private var pointer = PointerRest()

    var body: some View {
        Group {
            if let host = desk.host {
                DisplayStage(host.model, scene: desk.scene) { PlayerSurface(desk.player) }
                    .onKeyPress(.space) { host.model.input(); host.model.togglePause(); return .handled }
                    .onKeyPress(.escape) {
                        guard host.model.cast != nil else { return .ignored }
                        host.model.endCast()
                        return .handled
                    }
                    .onContinuousHover { _ in
                        host.model.input()
                        pointer.moved()
                    }
            } else { Color.black }
        }
        .frame(minWidth: 480, minHeight: 270).background(.black).focusable().focusEffectDisabled()
        .background(WindowSetup())
        .onAppear { desk.beDisplay() }
        .onDisappear {
            NSCursor.unhide()
            desk.stopBeingDisplay()
        }
    }
}

/// Hides the pointer once it has rested, as a film player does.
@MainActor
private final class PointerRest {
    private var work: Task<Void, Never>?
    func moved() {
        work?.cancel()
        work = Task {
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { NSCursor.setHiddenUntilMouseMoves(true) }
        }
    }
}

/// Black to the edges, and full screen from the start.
private struct WindowSetup: NSViewRepresentable {
    final class Probe: NSView {
        override func viewDidMoveToWindow() {
            guard let window else { return }
            window.backgroundColor = .black
            window.titlebarAppearsTransparent = true
            window.collectionBehavior.insert(.fullScreenPrimary)
            window.isMovableByWindowBackground = true
            #if DEBUG
            if ProcessInfo.processInfo.environment["CONTRAIL_WINDOW"] != nil { return }
            #endif
            DispatchQueue.main.async { if !window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) } }
        }
    }
    func makeNSView(context: Context) -> Probe { Probe() }
    func updateNSView(_: Probe, context: Context) {}
}
