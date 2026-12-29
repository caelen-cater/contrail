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
    let sharing: Sharing
    let share = ScreenShare()
    /// The display that this Mac is, while it is one.
    private(set) var host: DisplayHost?
    let player = ScreenPlayer()
    /// The sky of that display.
    let sky: SkyStage

    private let finder = Finder()
    @ObservationIgnored private var network: NetworkWatch?
    private let vault: any Vault, drawer: Drawer
    private var kept: DisplaySettings
    #if DEBUG
    private let staged = Staged()
    #endif

    var sender: SenderModel { sharing.sender }
    var display: DisplayLink? { sender.display }
    var isSharing: Bool { sharing.isOn }
    /// Something was chosen, and is on its way to the display.
    var isStarting: Bool { sharing.isStarting }
    /// What went wrong with what was shown last.
    var trouble: ShareFailure? { sharing.trouble }

    init() {
        var vault: any Vault = KeychainVault(), drawer = Drawer()
        #if DEBUG
        if staged.forgets { (vault, drawer) = (MemoryVault(), Drawer(nil)) }
        Staging.hour = staged.hour
        Staging.site = staged.value("SHOWN")
        sky = SkyStage(wish: staged.sky)
        #else
        sky = SkyStage()
        #endif
        self.vault = vault
        self.drawer = drawer
        kept = drawer.get(DisplaySettings.self, "display") ?? DisplaySettings()
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        sharing = Sharing(SenderModel(
            profile: DeviceProfile(
                name: Self.name, kind: Self.kind, app: "contrail-macos/\(version)",
                capabilities: Capabilities(
                    modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 3840, height: 2160, fps: 60)], audio: []
                )
            ),
            vault: vault, drawer: drawer
        ) { URLSessionWire() })
        finder.changed = { [weak self] in self?.sender.found($0) }
        finder.blocked = { [weak self] in self?.sender.isNetworkBlocked = $0 }
        network = NetworkWatch { [weak self] in if $0 { self?.display?.hurry() } }
        share.stopped = { [weak self] in self?.sharing.stop() }
        sharing.letGo = { [weak self] in self?.share.stop() }
        ContrailMacApp.Delegate.open = { [weak self] url in self?.open(link: url.absoluteString) }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.display?.hurry()
                self?.host?.wake()
            }
        }
        stayAwake()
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

    /// Looks for displays on this network, from now on.
    func look() {
        finder.start()
        finder.wake()
    }

    func open(link: String) {
        look()
        Task { await sharing.reach { await $0.open(link: link) } }
    }
    func choose(_ choice: SendView.Choice) { Task { await sharing.reach { await $0.open(oneOf: choice.id) } } }
    func open(code: String) { Task { await sharing.reach { await $0.open(code: code) } } }
    func open(_ known: KnownDisplay) { Task { await sharing.reach { await $0.open(known) } } }
    func leave() { sharing.leave() }

    // MARK: Showing something

    @ObservationIgnored private var awake: (any NSObjectProtocol)?

    /// What comes from this Mac ends when it sleeps, and the system slows down an app that has no window.
    private func stayAwake() {
        let isNeeded = withObservationTracking { sharing.isStarting || display?.mine.map { $0.mode != .url } == true } onChange: { [weak self] in
            Task { @MainActor in self?.stayAwake() }
        }
        guard isNeeded != (awake != nil) else { return }
        if let awake { ProcessInfo.processInfo.endActivity(awake) }
        awake = isNeeded ? ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical, .idleDisplaySleepDisabled], reason: "Something of this Mac is on a display") : nil
    }

    func shareScreen() {
        Task {
            sharing.trouble = nil
            do {
                if try await share.choose() { await sharing.show(share.feed, as: .screen) }
            } catch { sharing.trouble = .from(error) }
        }
    }

    func play(address: String) {
        share.stop()
        Task { await sharing.play(address: address) }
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
        share.stop()
        Task { await sharing.show(file: Stills.ready(file)) }
    }

    /// The person has agreed to replace what somebody else is showing.
    func replace() { sharing.replace() }
    func dismiss() { sharing.dismiss() }
    func stop() { sharing.stop() }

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
            awake = isBusy ? ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical, .idleDisplaySleepDisabled], reason: "Something is being cast") : nil
        }
        host.start()
        host.model.input()
        self.host = host
    }

    func stopBeingDisplay() {
        if let host { kept = host.model.settings }
        host?.stop()
        host = nil
    }

    /// What this Mac shows and whom it lets in while it is a display. It can be chosen before it is one.
    var asDisplay: DisplaySettings {
        get { host?.model.settings ?? kept }
        set {
            if let host { host.model.change { $0 = newValue } } else {
                kept = newValue
                drawer.set(newValue, "display")
            }
        }
    }

    #if DEBUG
    private func stage() {
        if let site = staged.value("SITE") { sender.site = site }
        if staged.value("ROLE") == "display" { beDisplay() }
        switch staged.value("SCENE") {
        case "which": sender.stage(several: ["Kitchen TV", "Studio", "Another display"])
        case "hidden": sender.isNetworkBlocked = true
        case "blocked": sender.failure = ShareFailure(.networkBlocked)
        default: break
        }
        // The app itself does not exist yet while this is being made.
        if staged.value("WINDOW") != nil { DispatchQueue.main.async { self.showWindow(isDisplay: self.host != nil) } }
        let puppet = Puppet(display: host?.model, sender: sender)
        puppet.trouble = { [weak self] in self?.sharing.trouble }
        puppet.watch(sky)
        puppet.more["mirror"] = { [weak self] _ in
            guard let self, let link = display else { return }
            share.pattern()
            let feed = share.feed
            try await link.mirror { try MirrorPeer(feed, servers: $0, capabilities: $1) }
        }
        puppet.more["count"] = { [weak self, weak puppet] _ in
            guard let self else { return }
            puppet?.counts = host == nil ? await MirrorPeer.latest?.counts() ?? [:] : await player.counts()
        }
        puppet.more["looking"] = { [weak self, weak puppet] _ in
            self?.look()
            puppet?.counts = ["is blocked": self?.finder.isBlocked == true ? 1 : 0]
        }
        puppet.more["open"] = { [weak self] link in
            guard let self else { return }
            await sharing.reach { await $0.open(link: link) }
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
            : staged.value("WINDOW") == "settings" ? NSHostingView(rootView: SettingsView(desk: self, tab: staged.value("SCENE") == "display" ? .display : .sharing)) : NSHostingView(rootView: SharePanel(desk: self))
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
    #endif
}
