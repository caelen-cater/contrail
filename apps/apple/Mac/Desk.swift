import AppKit
import ContrailKit
import ContrailLook
import ContrailMedia
import ContrailSky
import SwiftUI
import UniformTypeIdentifiers

/// Everything that the Mac app does, without its views: it shares to displays, and can be one.
@MainActor @Observable
final class Desk {
    /// What is being shared from here.
    enum Source: Equatable {
        case screen, link, file(String)
        var isMirror: Bool { self == .screen }
    }

    let sender: SenderModel
    let share = ScreenShare()
    /// The display that this Mac is, while it is one.
    private(set) var host: DisplayHost?
    let player = ScreenPlayer()
    let scene: SkyScene

    private(set) var source: Source?
    /// Something was chosen, and is on its way to the display.
    private(set) var isStarting = false
    /// What went wrong with what was shown last.
    var trouble: ShareFailure?
    /// What was being shown when somebody else turned out to be showing something.
    private var again: ((String?) async -> Void)?

    private let finder = Finder()
    private let vault: any Vault, drawer: Drawer
    #if DEBUG
    private let staged = Staged()
    #endif

    var display: DisplayLink? { sender.display }
    var isSharing: Bool { display?.mine != nil }

    init() {
        var vault: any Vault = KeychainVault(), drawer = Drawer()
        #if DEBUG
        if staged.forgets { (vault, drawer) = (MemoryVault(), Drawer(nil)) }
        Staging.hour = staged.hour
        Staging.site = staged.value("SHOWN")
        scene = SkyScene(frozenAt: staged.clock)
        #else
        scene = SkyScene()
        #endif
        self.vault = vault
        self.drawer = drawer
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        sender = SenderModel(
            profile: DeviceProfile(
                name: Self.name, kind: Self.kind, app: "contrail-macos/\(version)",
                capabilities: Capabilities(
                    modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 3840, height: 2160, fps: 60)], audio: []
                )
            ),
            vault: vault, drawer: drawer
        ) { URLSessionWire() }
        finder.changed = { [weak self] in self?.sender.found($0) }
        finder.start()
        share.stopped = { [weak self] in
            guard let self, source == .screen else { return }
            Task { try? await self.display?.stop() }
        }
        ContrailMacApp.Delegate.open = { [weak self] url in self?.open(link: url.absoluteString) }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.display?.hurry()
                self?.host?.wake()
            }
        }
        #if DEBUG
        stage()
        #endif
    }

    private static var name: String { Host.current().localizedName ?? "Mac" }
    /// Only a Mac with a battery is a laptop.
    private static var kind: DeviceKind {
        var size = 0
        sysctlbyname("hw.model", nil, &size, nil, 0)
        var model = [CChar](repeating: 0, count: max(1, size))
        sysctlbyname("hw.model", &model, &size, nil, 0)
        return model.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }.contains("Book") ? .laptop : .desktop
    }

    // MARK: Finding a display

    func open(link: String) { Task { await reach { await self.sender.open(link: link) } } }
    func open(code: String) { Task { await reach { await self.sender.open(code: code) } } }
    func open(_ known: KnownDisplay) { Task { await reach { await self.sender.open(known) } } }

    private func reach(_ work: @escaping @MainActor () async -> Void) async {
        forgetWhatWasShown()
        await work()
        display?.castEnded = { [weak self] end in self?.ended(end) }
    }

    func leave() {
        forgetWhatWasShown()
        sender.leave()
    }

    private func forgetWhatWasShown() {
        share.stop()
        (source, trouble, again, isStarting) = (nil, nil, nil, false)
    }

    // MARK: Showing something

    func shareScreen() {
        Task {
            trouble = nil
            do {
                guard try await share.choose() else { return }
                await show(.screen) { [self] link, takeover in
                    let feed = share.feed
                    try await link.mirror(title: nil, takeover: takeover) { servers, capabilities in
                        try MirrorPeer(feed, servers: servers, capabilities: capabilities)
                    }
                }
            } catch { trouble = .from(error) }
        }
    }

    func play(address: String) {
        Task {
            await show(.link) { link, takeover in try await link.play(address: address, takeover: takeover) }
        }
    }

    func chooseFile() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.movie, .audio, .image]
        panel.message = "Choose a film, a picture or music to show on \(display?.name ?? "the display")"
        panel.prompt = "Show"
        NSApp.activate()
        panel.begin { [weak self] answer in
            MainActor.assumeIsolated {
                if answer == .OK, let file = panel.url { self?.show(file: file) }
            }
        }
    }

    func show(file: URL) {
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0, type = UTType(filenameExtension: file.pathExtension)
        let offer = DisplayLink.FileOffer(name: file.lastPathComponent, size: Int64(size), mime: type?.preferredMIMEType)
        Task {
            await show(.file(file.lastPathComponent)) { [weak self] link, takeover in
                try await link.play(file: offer, takeover: takeover) { servers, number in
                    try FilePeer(file, number: number, servers: servers) { self?.trouble = ShareFailure(.fileGone) }
                }
            }
        }
    }

    private func show(_ next: Source, _ work: @escaping @MainActor (DisplayLink, String?) async throws -> Void) async {
        again = { [weak self] takeover in
            guard let self, let link = display else { return }
            (trouble, isStarting, source) = (nil, true, next)
            do {
                try await work(link, takeover)
                again = nil
            } catch {
                let failure = ShareFailure.from(error)
                if failure.reason != .cancelled { trouble = failure }
                if failure.reason != .busy { share.stop() }
                source = nil
            }
            isStarting = false
        }
        await again?(nil)
    }

    /// The person has agreed to replace what somebody else is showing.
    func replace() {
        let sid = trouble?.sid
        Task { await again?(sid) }
    }

    func stop() {
        Task {
            do { try await display?.stop() } catch { trouble = .from(error) }
        }
    }

    private func ended(_ end: DisplayLink.End) {
        share.stop()
        source = nil
        if case .failed(let failure) = end, failure.reason != .cancelled { trouble = failure }
    }

    // MARK: Being a display

    func beDisplay() {
        guard host == nil else { return }
        let size = NSScreen.main.map { ($0.frame.width * $0.backingScaleFactor, $0.frame.height * $0.backingScaleFactor) } ?? (1920, 1080)
        let host = DisplayHost(
            profile: DeviceProfile(
                name: Self.name, kind: .display, app: "contrail-macos",
                capabilities: Capabilities(
                    modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)], audio: ["opus"],
                    mime: ScreenPlayer.types, screen: ScreenSize(width: Int32(size.0), height: Int32(size.1)), volume: true
                )
            ),
            player: player, vault: Shelf(vault), drawer: drawer
        )
        #if DEBUG
        staged.prepare(host.model)
        #endif
        var awake: (any NSObjectProtocol)?
        host.model.isBusy = { isBusy in
            if let token = awake { ProcessInfo.processInfo.endActivity(token) }
            awake = isBusy ? ProcessInfo.processInfo.beginActivity(options: [.idleDisplaySleepDisabled, .userInitiated], reason: "Something is being cast") : nil
        }
        host.start()
        host.model.input()
        self.host = host
    }

    func stopBeingDisplay() {
        host?.stop()
        host = nil
    }

    #if DEBUG
    private func stage() {
        if let site = staged.value("SITE") { sender.site = site }
        if staged.value("ROLE") == "display" { beDisplay() }
        // The app itself does not exist yet while this is being made.
        if staged.value("WINDOW") != nil { DispatchQueue.main.async { self.showWindow(isDisplay: self.host != nil) } }
        let puppet = Puppet(display: host?.model, sender: sender)
        puppet.more["mirror"] = { [weak self] _ in
            guard let self, let link = display else { return }
            share.pattern()
            let feed = share.feed
            try await link.mirror { [weak self] in
                let peer = try MirrorPeer(feed, servers: $0, capabilities: $1)
                self?.testPeer = peer
                return peer
            }
        }
        puppet.more["count"] = { [weak self, weak puppet] _ in
            guard let self else { return }
            puppet?.counts = host == nil ? await testPeer?.soundCounts() ?? [:] : await player.soundCounts()
        }
        puppet.more["open"] = { [weak self] link in
            guard let self else { return }
            await reach { await self.sender.open(link: link) }
        }
        // The app may read no file that nobody has given it, so a test gives it an address and it makes a file of that.
        puppet.more["file"] = { [weak self] address in
            guard let url = URL(string: address) else { return }
            let file = URL.temporaryDirectory.appending(path: url.lastPathComponent)
            try await URLSession.shared.data(from: url).0.write(to: file)
            self?.show(file: file)
        }
        staged.obey(puppet)
    }

    /// The panel of the menu bar cannot be opened by a program, and a test wants a window of a known size.
    private func showWindow(isDisplay: Bool) {
        if staged.value("DARK") != nil { NSApp.appearance = NSAppearance(named: .darkAqua) }
        let view: NSView = isDisplay ? NSHostingView(rootView: DisplayWindow(desk: self))
            : staged.value("WINDOW") == "settings" ? NSHostingView(rootView: SettingsView(desk: self)) : NSHostingView(rootView: SharePanel(desk: self))
        view.setFrameSize(isDisplay ? NSSize(width: 1280, height: 720) : view.fittingSize)
        let window = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = view
        window.isReleasedWhenClosed = false
        if let screen = NSScreen.main?.visibleFrame {
            window.setFrameTopLeftPoint(isDisplay ? NSPoint(x: screen.minX, y: screen.maxY) : NSPoint(x: screen.maxX - view.frame.width - 20, y: screen.maxY - 20))
        }
        window.orderFrontRegardless()
        staging = window
    }
    @ObservationIgnored private var staging: NSWindow?
    @ObservationIgnored private weak var testPeer: MirrorPeer?
    #endif
}

/// The keys of the display that a Mac can be are not those of the sender: the two are different devices to everybody else.
@MainActor
private final class Shelf: Vault {
    private let vault: any Vault
    init(_ vault: any Vault) { self.vault = vault }
    func read(_ name: String) -> Data? { vault.read("display.\(name)") }
    func write(_ data: Data?, _ name: String) { vault.write(data, "display.\(name)") }
}
