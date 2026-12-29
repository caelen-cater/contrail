import AVFoundation
import ContrailKit
import ContrailLook
import ContrailMedia
import ContrailSky
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Everything that the app for iPhone and iPad does, without its views: it shares to displays, and can be one.
@MainActor @Observable
final class Pocket {
    enum Page: Equatable { case main, code, scan, address, settings, name, site, displays, about, licences }

    let sharing: Sharing
    let camera = CameraShare(), scanner = Scanner()
    /// The sky of the app's own screens. It is a quiet picture: it is there to stand on, a phone in the hand has better uses for its
    /// battery, and what is sent from here wants the graphics card.
    let sky = SkyStage(.quiet)
    /// The sky of the display that this device is, while it is one.
    let displaySky: SkyStage
    /// The display that this device is, while it is one.
    private(set) var host: DisplayHost?
    let player = ScreenPlayer()

    var page = Page.main
    let code = CodeEntry()
    /// Where the card is on the screen, for what stands beside it.
    var card = CGRect.zero
    /// The photo that is on a display, to be seen here as well.
    private(set) var still: Stills.Still?
    /// Something was picked, and is being made ready.
    private(set) var isPreparing = false

    private let screen: (any ScreenSource)?
    private let finder = Finder()
    @ObservationIgnored private var network: NetworkWatch?
    private let vault: any Vault, drawer: Drawer
    /// What has to be kept for as long as it is shown.
    @ObservationIgnored private var held: URL?
    /// The clock and the battery at the top, whoever draws them.
    @ObservationIgnored var bar = BarLook() { didSet { if bar != oldValue { barChanged?() } } }
    @ObservationIgnored var barChanged: (() -> Void)?
    /// A scene that a test wants to see, without a display. Only debug builds ever have one.
    private var stagedView: SendView?
    private(set) var stagedBackdrop: String?
    #if DEBUG
    private let staged = Staged(), pattern = TestPicture()
    private(set) var stagedScene = ""
    /// The scene that the views have drawn last.
    @ObservationIgnored var drawnScene = ""
    @ObservationIgnored private let rest = Rest()
    #endif

    static let isPad = UIDevice.current.userInterfaceIdiom == .pad
    /// What people call this device.
    static let device = isPad ? "iPad" : "iPhone"

    var sender: SenderModel { sharing.sender }
    /// The displays that let this device in without a code.
    var known: [SendView.Choice] {
        if let stagedView { return stagedView.choices.filter(\.isKnown) }
        return sender.known.map { SendView.Choice(id: $0.id, name: $0.name) }
    }
    func forget(_ display: SendView.Choice) { sender.known.first { $0.id == display.id }.map(sender.forget) }

    /// Whether a test holds the picture still.
    var isStill: Bool { stagedView != nil }
    /// Whether a test wants to see the settings of the display from the start.
    var showsSettings: Bool {
        #if DEBUG
        return staged.value("PANEL") != nil
        #else
        return false
        #endif
    }
    /// An hour of a model day in place of the time, for pictures.
    var hour: Double? {
        #if DEBUG
        return Staging.hour
        #else
        return nil
        #endif
    }
    var view: SendView {
        if let stagedView { return stagedView }
        var view = sharing.view(device: Self.device)
        if isPreparing { view.scene = .sending }
        return view
    }

    init() {
        var vault: any Vault = Vaults.shared, drawer = Drawer()
        #if DEBUG
        if staged.forgets { (vault, drawer) = (MemoryVault(), Drawer(nil)) }
        Staging.hour = staged.hour
        Staging.site = staged.value("SHOWN")
        displaySky = SkyStage(wish: staged.sky)
        screen = staged.value("PATTERN") != nil ? PatternScreen() : ScreenSources.best
        #else
        displaySky = SkyStage()
        screen = ScreenSources.best
        #endif
        self.vault = vault
        self.drawer = drawer
        sharing = Sharing(SenderModel(profile: Vaults.profile(part: "ios"), vault: vault, drawer: drawer) { URLSessionWire() })
        sharing.letGo = { [weak self] in self?.letGo() }
        screen?.stopped = { [weak self] in self?.sharing.stop() }
        // Whatever was lent before the app was closed is nobody's any more.
        sender.takeBack()
        finder.changed = { [weak self] in self?.sender.found($0) }
        finder.blocked = { [weak self] in self?.sender.isNetworkBlocked = $0 }
        network = NetworkWatch { [weak self] in if $0 { self?.sharing.display?.hurry() } }
        #if DEBUG
        stage()
        #endif
    }

    /// The app has come to the front.
    func wake() {
        // The system asks about the network the first time, which nobody should have to answer before they know what it is for.
        if !sender.known.isEmpty { finder.start() }
        finder.wake()
        sender.refresh()
        sharing.display?.hurry()
        host?.wake()
    }

    // MARK: Getting to a display

    func open(url: URL) {
        if url.isFileURL { return show(file: url) }
        if let link = Address.link(in: url.absoluteString) { open(link: link) }
    }

    func open(link: String) {
        stopBeingDisplay()
        page = .main
        finder.start()
        Task { await sharing.reach { await $0.open(link: link) } }
    }

    func open(_ choice: SendView.Choice) {
        if let known = sender.known.first(where: { $0.id == choice.id }) {
            page = .main
            Task { await sharing.reach { await $0.open(known) } }
        } else { type() }
    }

    /// One of several displays that have the code which was typed.
    func choose(_ choice: SendView.Choice) { Task { await sharing.reach { await $0.open(oneOf: choice.id) } } }

    /// Asks for a code, on the sky.
    func type() {
        code.clear()
        page = .code
        finder.start()
        Task { code.longest = await sender.codeLength() }
    }

    func send(code typed: TypedCode) {
        Task {
            await sharing.reach { await $0.open(code: typed.characters) }
            // What cannot be put right by typing again is said on the card, with a button for what can be done.
            if sender.display != nil || !sender.several.isEmpty || sender.failure.map(sender.why)?.reason == .networkBlocked {
                page = .main
                code.clear()
            } else if let failure = sender.failure {
                let said = Words.explain(failure, display: nil, device: Self.device)
                code.problem = "\(said.title). \(said.body)"
                sender.failure = nil
            }
        }
    }

    /// Back to the start. What comes from this device ends.
    func leave() {
        page = .main
        sharing.leave()
    }

    // MARK: Showing something

    func share(_ source: Sharing.Source) {
        page = .main
        switch source {
        case .screen: shareScreen()
        case .camera: shareCamera()
        default: break
        }
    }

    /// Whether the screen can be shared from in here. Otherwise a button of the system's starts the extension that does.
    var hasScreen: Bool { screen != nil }

    private func shareScreen() {
        guard let screen else { return }
        Task {
            sharing.trouble = nil
            do {
                guard try await screen.choose() else { return }
                letGo(keepsScreen: true)
                await sharing.show(screen.feed, as: .screen)
            } catch { sharing.trouble = .from(error) }
        }
    }

    private func shareCamera() {
        Task {
            letGo()
            do {
                #if DEBUG
                if staged.value("PUPPET") != nil, AVCaptureDevice.default(for: .video) == nil {
                    pattern.start(into: camera.feed)
                    return await sharing.show(camera.feed, as: .camera)
                }
                #endif
                try await camera.start()
                stayAwake()
                await sharing.show(camera.feed, as: .camera)
            } catch { sharing.trouble = .from(error) }
        }
    }

    func play(address: String) {
        page = .main
        letGo()
        Task { await sharing.play(address: address, title: Address.title(address)) }
    }

    func show(_ picked: PhotosPickerItem) {
        page = .main
        isPreparing = true
        Task {
            defer { isPreparing = false }
            do {
                guard let media = try await picked.loadTransferable(type: PickedMedia.self) else { throw ShareFailure(.fileGone) }
                show(file: media.file, name: picked.supportedContentTypes.contains { $0.conforms(to: .image) } ? "Photo" : "Video", isOurs: true)
            } catch { sharing.trouble = ShareFailure(.fileGone, detail: "\(error)") }
        }
    }

    /// - Parameter isOurs: whether it is a copy, which can be deleted once it has been shown.
    func show(file: URL, name: String? = nil, isOurs: Bool = false) {
        letGo()
        _ = file.startAccessingSecurityScopedResource()
        Task {
            let ready = await Task.detached { Stills.ready(file) }.value
            if ready != file { release(file, isOurs: isOurs) }
            held = ready
            isHeldOurs = isOurs || ready != file
            still = UTType(filenameExtension: ready.pathExtension)?.conforms(to: .image) == true ? await Task.detached { Stills.small(ready) }.value : nil
            stayAwake()
            await sharing.show(file: ready, name: "\(name ?? Address.withoutEnding(file.lastPathComponent)).\(ready.pathExtension)")
        }
    }
    @ObservationIgnored private var isHeldOurs = false

    private func release(_ file: URL, isOurs: Bool) {
        file.stopAccessingSecurityScopedResource()
        if isOurs { try? FileManager.default.removeItem(at: file) }
    }

    private func letGo(keepsScreen: Bool = false) {
        if !keepsScreen { screen?.stop() }
        camera.stop()
        #if DEBUG
        pattern.stop()
        #endif
        if let held { release(held, isOurs: isHeldOurs) }
        (held, still) = (nil, nil)
        UIApplication.shared.isIdleTimerDisabled = host != nil
    }

    /// What comes from here ends when this device goes to sleep.
    private func stayAwake() { UIApplication.shared.isIdleTimerDisabled = true }

    // MARK: Being a display

    func beDisplay() {
        guard host == nil else { return }
        leave()
        let screen = UIScreen.main.nativeBounds.size
        let host = DisplayHost(
            profile: DeviceProfile(
                name: sender.name, kind: .display, app: "contrail-ios/\(Vaults.version)",
                capabilities: Capabilities(
                    modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)], audio: ["opus"],
                    mime: ScreenPlayer.types, screen: ScreenSize(width: Int32(max(screen.width, screen.height)), height: Int32(min(screen.width, screen.height))), volume: true
                )
            ),
            player: player, vault: Shelf(vault), drawer: drawer
        )
        #if DEBUG
        staged.prepare(host.model)
        #endif
        host.start()
        // Somebody has just touched it, so a question may have buttons.
        host.model.input()
        self.host = host
        stayAwake()
    }

    func stopBeingDisplay() {
        guard let host else { return }
        host.stop()
        self.host = nil
        UIApplication.shared.isIdleTimerDisabled = false
    }

    // MARK: Tests

    #if DEBUG
    private func stage() {
        if let site = staged.value("SITE") { sender.site = site }
        if let name = staged.value("NAME") { sender.rename(name) }
        if staged.value("ROLE") == "display" { beDisplay() }
        let puppet = Puppet(display: host?.model, sender: sender)
        puppet.trouble = { [weak self] in self?.sharing.trouble }
        puppet.watch(displaySky)
        puppet.more["open"] = { [weak self] link in
            guard let self else { return }
            await sharing.reach { await $0.open(link: link) }
        }
        puppet.more["play"] = { [weak self] address in
            guard let self else { return }
            await sharing.play(address: address)
            if let trouble = sharing.trouble { throw trouble }
        }
        puppet.more["mirror"] = { [weak self] _ in self?.share(.screen) }
        puppet.more["camera"] = { [weak self] _ in self?.share(.camera) }
        puppet.more["count"] = { [weak self, weak puppet] _ in
            guard let self else { return }
            puppet?.counts = host == nil ? await MirrorPeer.latest?.counts() ?? [:] : await player.counts()
        }
        puppet.more["file"] = { [weak self] address in
            guard let url = URL(string: address) else { return }
            let file = URL.temporaryDirectory.appending(path: url.lastPathComponent)
            try await URLSession.shared.data(from: url).0.write(to: file)
            self?.show(file: file)
        }
        if let address = staged.value("SHARE").flatMap(URL.init) { offer(address) }
        puppet.more["scene"] = { [weak self] name in
            guard let self else { return }
            stage(name)
            try await rest.wait { self.drawnScene == name && self.sky.picture != nil } hasKeyboard: { name == "number" }
        }
        puppet.more["turn"] = { way in
            for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: way == "across" ? .landscapeRight : .portrait))
            }
        }
        staged.obey(puppet)
    }

    /// The system's own share sheet, as another app would open it.
    private func offer(_ address: URL) {
        Task {
            try? await Task.sleep(for: .seconds(3))
            guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene, let front = scene.keyWindow?.rootViewController else { return }
            let sheet = UIActivityViewController(activityItems: [address], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = front.view
            front.present(sheet, animated: true)
        }
    }

    private func stage(_ name: String) {
        guard let staged = Gallery.view(name) else {
            stagedView = nil
            stagedScene = name
            page = .main
            return
        }
        stagedView = staged.view
        stagedScene = name
        page = staged.page
        stagedBackdrop = staged.backdrop
        code.stage(staged.code, problem: staged.problem)
    }
    #endif
}

/// A code while it is typed.
@MainActor @Observable
final class CodeEntry {
    private(set) var code = TypedCode()
    /// What is wrong with it, or with a character that was left out.
    var problem: String?
    /// The length of the longest code that the site gives out, if it says.
    @ObservationIgnored var longest: Int?
    @ObservationIgnored private var sending: Task<Void, Never>?

    func clear() {
        sending?.cancel()
        code = TypedCode()
        problem = nil
    }

    /// Takes what the field would hold now, and says what it holds.
    func edit(_ raw: String, link: (String) -> Void, whole: @escaping @MainActor (TypedCode) -> Void) -> String {
        if let found = Address.link(in: raw) {
            link(found)
            return ""
        }
        let read = TypedCode.read(raw, caret: raw.count, before: code)
        code = read.code
        problem = read.rejected.map(Words.rejected)
        sending?.cancel()
        if code.isComplete(longest: longest) == .yes {
            sending = Task {
                // Long enough to see the last character arrive.
                try? await Task.sleep(for: .milliseconds(220))
                if !Task.isCancelled { whole(code) }
            }
        }
        return code.shown
    }

    var canGo: Bool { code.isComplete(longest: longest) != .no }

    #if DEBUG
    func stage(_ typed: String, problem: String?) {
        code = TypedCode.read(typed, caret: typed.count, before: TypedCode()).code
        self.problem = problem
    }
    #endif
}

/// A photo or a video of the library, as a copy of our own.
struct PickedMedia: Transferable {
    let file: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie, importing: take)
        FileRepresentation(importedContentType: .image, importing: take)
    }

    private static func take(_ received: ReceivedTransferredFile) throws -> PickedMedia {
        let copy = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).\(received.file.pathExtension)")
        try FileManager.default.copyItem(at: received.file, to: copy)
        return PickedMedia(file: copy)
    }
}
