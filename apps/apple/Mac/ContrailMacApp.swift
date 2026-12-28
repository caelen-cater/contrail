import ContrailKit
import ContrailLook
import ContrailMedia
import SwiftUI

@main
struct ContrailMacApp: App {
    @State private var desk = Desk()
    @NSApplicationDelegateAdaptor private var delegate: Delegate

    var body: some Scene {
        MenuBarExtra {
            SharePanel(desk: desk)
        } label: {
            Image(nsImage: MenuIcon.image(isBusy: desk.isSharing)).accessibilityLabel("Contrail")
        }
        .menuBarExtraStyle(.window)

        Window("Contrail", id: DisplayWindow.id) { DisplayWindow(desk: desk) }
            .windowStyle(.hiddenTitleBar).defaultSize(width: 1280, height: 720).onlyWhenAsked()

        Settings { SettingsView(desk: desk) }
    }

    /// Takes links from a scanned code or from the web page, which offers "Open in the app".
    final class Delegate: NSObject, NSApplicationDelegate {
        @MainActor static var open: ((URL) -> Void)?
        func application(_: NSApplication, open urls: [URL]) { urls.first.map { Self.open?($0) } }
        func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { false }
    }
}

private extension Scene {
    /// A Mac does not become a display because it was one when it was last switched off.
    func onlyWhenAsked() -> some Scene {
        if #available(macOS 15, *) { return defaultLaunchBehavior(.suppressed).restorationBehavior(.disabled) }
        return self
    }
}

/// The three streaks of the mark, for the menu bar: the system gives them its colour.
@MainActor
enum MenuIcon {
    private static var made: [Bool: NSImage] = [:]

    static func image(isBusy: Bool) -> NSImage {
        if let known = made[isBusy] { return known }
        let renderer = ImageRenderer(content: ContrailMark(isBusy ? [.black] : [.black.opacity(0.55), .black, .black.opacity(0.8)]).frame(width: 17, height: 17))
        renderer.scale = 3
        let image = renderer.nsImage ?? NSImage()
        image.isTemplate = true
        made[isBusy] = image
        return image
    }
}
