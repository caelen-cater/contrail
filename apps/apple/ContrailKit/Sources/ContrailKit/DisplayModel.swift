import ContrailCore
import Foundation
import Observation

/// A device that shows what others send. The core decides who may do what, a player plays, the director says what is on
/// the display, and this ties them together.
@MainActor @Observable
public final class DisplayModel {
    // MARK: What the screen shows

    public private(set) var phase = Director.Phase.home
    /// Whether the picture of the cast is in place. It changes only while the screen is black.
    public private(set) var isVideoOn = false
    public private(set) var invitation = Invitation()
    public private(set) var question: Question?
    public private(set) var cast: Cast?
    public private(set) var notice: String?
    public private(set) var weather: WeatherReport?
    public private(set) var devices: [KnownDevice] = []
    /// Goes up with every change of the settings that the sky or the face goes by.
    public private(set) var settings: DisplaySettings
    /// Whether the code stands over the cast, because somebody has just pressed a button.
    public private(set) var showsCodeOverCast = false

    /// How to get in: what the card on the home screen says.
    public struct Invitation: Equatable, Sendable {
        public enum Problem: Sendable { case connecting, offline, locked }
        /// The two groups of the code.
        public var code: [String]?
        /// Where to type it.
        public var site: String?
        /// What the QR code holds.
        public var link: String?
        public var problem: Problem?
        public init(code: [String]? = nil, site: String? = nil, link: String? = nil, problem: Problem? = .connecting) {
            self.code = code
            self.site = site
            self.link = link
            self.problem = problem
        }
    }

    /// Somebody new wants to share.
    public struct Question: Equatable, Identifiable, Sendable {
        public var id: Int64
        public var name: String
        /// The number to type there, when nothing has pressed a button here yet.
        public var number: String?
        /// How long there is to answer.
        public var asked = Date(), until: Date
        public var waiting: Int
        public init(id: Int64, name: String, number: String?, until: Date, waiting: Int) {
            self.id = id
            self.name = name
            self.number = number
            self.until = until
            self.waiting = waiting
        }
    }

    public struct Cast: Equatable, Sendable {
        public var by: String
        public var title: String?
        public var mode: CastMode
        public var isSoundOnly = false
        public var state = PlaybackState.connecting
        public var position: Int64 = 0
        public var duration: Int64?
        /// When the position was right.
        public var positionAt = Date()
    }

    public struct KnownDevice: Equatable, Identifiable, Sendable {
        public var id: String
        public var name: String
        public var kind: DeviceKind
        public var lastSeen: Date
        public var isConnected: Bool
    }

    // MARK: What it is made of

    public let player: any CastPlayer
    private let drawer: Drawer
    private let vault: any Vault
    private let makeWire: () -> any Wire
    private let profile: DeviceProfile
    private var engine: ReceiverEngine?
    private var director = Director()
    private let directorAlarm = Alarm(), codeAlarm = Alarm(), volumeAlarm = Alarm()
    private let watch = WeatherWatch()
    /// Where apps on the same network find this display.
    private var addresses: [String] = []

    private var load: Int64?
    /// Where the player is, which it says every second.
    private(set) var progress = Progress()
    private(set) var isPicture = false
    private var lastReport = PlayerState.loading
    /// Offers wait here for the servers that their answer needs.
    private var offered: (RtcDescription, [RtcCandidate])?

    /// Told whenever what this display announces on its network has changed.
    @ObservationIgnored public var advertise: ((Advertisement) -> Void)?
    /// Told when a cast begins and ends, for a display that sleeps by itself.
    @ObservationIgnored public var isBusy: ((Bool) -> Void)?

    /// - Parameter profile: what this device is and can play. Its name is what is used until the owner chooses one.
    public init(
        profile: DeviceProfile, player: any CastPlayer, vault: any Vault, drawer: Drawer, wire: @escaping () -> any Wire
    ) {
        self.profile = profile
        self.player = player
        self.vault = vault
        self.drawer = drawer
        makeWire = wire
        settings = drawer.get(DisplaySettings.self, "display") ?? DisplaySettings()
        player.heard = { [weak self] event in self?.heard(event) }
        watch.changed = { [weak self] in
            guard let self else { return }
            weather = watch.report
        }
    }

    public var name: String { settings.name.isEmpty ? profile.name : settings.name }

    // MARK: Starting and stopping

    public func start() {
        guard engine == nil else { return }
        // Another app cannot have written these, so what cannot be read is from a version long gone: begin again.
        let identity = vault.identity(newIdentity)
        guard let engine = (try? make(identity, vault.read("receiver"))) ?? (try? make(identity, nil))
            ?? (try? make(newKeys(), nil)) else { return }
        self.engine = engine
        engine.heard = { [weak self] event in self?.heard(event) }
        player.setVolume(VolumeLevel(level: Int32(settings.volume), muted: false))
        engine.start()
        show(engine.read { $0.offer() })
        readDevices()
        watchWeather()
    }

    private func watchWeather() { watch.set(place: settings.weather == .off ? nil : settings.place, unit: settings.degreeUnit) }

    private func newKeys() -> Data {
        vault.write(nil, "identity")
        return vault.identity(newIdentity)
    }

    private func make(_ identity: Data, _ state: Data?) throws -> ReceiverEngine {
        let profile = DeviceProfile(name: name, kind: profile.kind, app: profile.app, capabilities: profile.capabilities)
        let usual = defaultSettings()
        let chosen = ReceiverSettings(
            // A site that makes no sense is one that nobody can reach: the owner sees that and can correct it.
            relay: settings.site.isEmpty ? nil : (try? readRelayAddress(text: settings.site))?.address, policy: policy,
            typedCodes: usual.typedCodes, addresses: addresses, maxChannels: usual.maxChannels,
            volume: VolumeLevel(level: Int32(settings.volume), muted: false)
        )
        return try ReceiverEngine(identity: identity, profile: profile, settings: chosen, state: state, wire: makeWire()) {
            [vault] state in vault.write(state, "receiver")
        }
    }

    public func stop() {
        engine?.shutDown()
        engine = nil
        player.stop()
    }

    private var policy: Policy {
        let approval: ApprovalRule = switch settings.approval {
        case .ask: .onscreen
        case .open: .open
        case .known: .allowlist
        }
        return Policy(approval: approval, rotateCode: settings.changesCode, remember: settings.remembers, askBy: .auto)
    }

    // MARK: What the owner does

    public func change(_ change: (inout DisplaySettings) -> Void) {
        let old = settings
        change(&settings)
        guard settings != old else { return }
        drawer.set(settings, "display")
        engine?.run { receiver, now in
            if settings.name != old.name { receiver.setName(now: now, name: name) }
            if settings.site != old.site {
                let relay = settings.site.isEmpty ? nil : (try? readRelayAddress(text: settings.site))?.address
                try? receiver.setRelay(now: now, relay: relay)
            }
            if settings.approval != old.approval || settings.changesCode != old.changesCode || settings.remembers != old.remembers {
                receiver.setPolicy(now: now, policy: policy)
            }
        }
        if let engine { advertise?(engine.read { $0.advertisement() }) }
        watchWeather()
    }

    /// Whether a site is one that this device could use.
    public static func isSite(_ text: String) -> Bool { text.isEmpty || (try? readRelayAddress(text: text)) != nil }

    public func answer(_ question: Question, allow: Bool, remember: Bool = true) {
        #if DEBUG
        if question.id == Self.staged { self.question = nil }
        #endif
        engine?.run { receiver, now in _ = receiver.answer(now: now, id: question.id, allow: allow, remember: remember) }
    }

    /// A button was pressed or the display was touched.
    public func input() {
        engine?.run { receiver, _ in receiver.input() }
        guard phase == .live else { return }
        showsCodeOverCast = true
        codeAlarm.set(after: 15_000) { [weak self] in self?.showsCodeOverCast = false }
    }

    public func endCast() { engine?.run { receiver, now in receiver.endSession(now: now) } }

    /// Somebody at the display presses play or pause. Everybody who shares here sees it.
    public func togglePause() {
        guard let cast, cast.mode != .mirror else { return }
        if cast.state == .paused { player.play() } else { player.pause() }
    }

    public func newCode() { engine?.run { receiver, now in receiver.rotate(now: now) } }

    public func forget(_ device: KnownDevice) {
        engine?.run { receiver, now in _ = receiver.forgetDevice(now: now, device: device.id) }
    }

    /// Where devices on the same network reach this one.
    public func listens(at addresses: [String]) {
        guard addresses != self.addresses else { return }
        self.addresses = addresses
        engine?.run { receiver, now in receiver.setAddresses(now: now, addresses: addresses) }
    }

    /// The device has woken up, or its network is back. The next attempt to reach the site is made now, and a connection that
    /// may have died without a word has to answer.
    public func hurry() {
        watch.look()
        engine?.run { receiver, now in receiver.hurry(now: now) }
    }

    /// Somebody on the same network has connected to our own port.
    public func acceptDirect() -> Int64? { engine?.acceptDirect() }

    public func heard(_ event: WireEvent) { engine?.heard(event) }

    /// The screen has finished moving.
    public func shows(_ shown: Director.Shown) {
        direct { $0.shows(shown, $1) }
    }

    // MARK: What the core says

    private func heard(_ event: ReceiverEvent) {
        switch event {
        case .relayChanged(let state):
            notice = switch state {
            case .replaced: Words.Display.replaced
            case .refused: Words.Display.refused(settings.site)
            default: nil
            }
        case .offerChanged(let offer):
            show(offer)
            if let engine { advertise?(engine.read { $0.advertisement() }) }
        case .promptChanged(let prompt):
            guard let engine else { return }
            let asked = question?.id == prompt.id ? question?.asked : nil
            question = Question(
                id: prompt.id, name: prompt.name, number: prompt.method == .number ? prompt.number : nil,
                until: engine.clock.date(of: prompt.expiresAt), waiting: Int(prompt.waiting)
            )
            if let asked { question?.asked = asked }
        case .promptClosed(let id):
            if question?.id == id { question = nil }
        case .player(let order): play(order)
        case .statusChanged(let status):
            guard var next = cast else { return }
            next.state = status.state
            next.position = status.media?.position ?? 0
            next.duration = status.media?.duration
            next.positionAt = Date()
            cast = next
        case .devicesChanged: readDevices()
        case .iceServersReady(let servers, _):
            guard let (offer, candidates) = offered else { return }
            offered = nil
            player.offer(offer, servers: servers)
            candidates.forEach(player.add)
        case .relayToken: break
        }
    }

    private func show(_ offer: Offer) {
        let problem: Invitation.Problem? = switch offer.problem {
        case .connecting: .connecting
        case .offline: .offline
        case .locked: .locked
        case nil: nil
        }
        // A code that only works for apps nearby would send everyone else to a page that cannot find it.
        let isUsable = problem == nil || problem == .locked
        invitation = Invitation(
            code: isUsable ? offer.code?.split(separator: " ").map(String.init) : nil,
            site: offer.site, link: isUsable ? offer.url : nil, problem: problem
        )
    }

    private func readDevices() {
        devices = (engine?.read { $0.devices() } ?? []).map {
            KnownDevice(
                id: $0.device, name: $0.name, kind: $0.kind,
                lastSeen: Date(timeIntervalSince1970: Double($0.lastSeenAt) / 1_000), isConnected: $0.connected
            )
        }.sorted { $0.lastSeen > $1.lastSeen }
    }

    private func play(_ order: PlayerOrder) {
        switch order {
        case .open(_, let mode, _, let ownerName, let title):
            offered = nil
            load = nil
            progress = Progress()
            isPicture = false
            lastReport = .loading
            notice = nil
            player.begin()
            if !isVideoOn { player.forget() }
            cast = Cast(by: ownerName, title: title, mode: mode)
            isBusy?(true)
            direct { $0.castStarted($1) }
        case .load(let media):
            isPicture = media.mime?.lowercased().hasPrefix("image/") == true
            if load != nil { direct { $0.pictureGone($1) } }
            load = media.load
            notice = nil
            if var next = cast {
                next.title = media.title ?? next.title
                next.isSoundOnly = false
                cast = next
            }
            progress = Progress(canSeek: !isPicture)
            lastReport = .loading
            player.load(LoadRequest(
                source: media.source, mime: media.mime, startAt: media.startAt, paused: media.paused, isPicture: isPicture
            ))
        case .play: player.play()
        case .pause: player.pause()
        case .seek(let position): player.seek(to: position)
        case .setVolume(let volume):
            player.setVolume(volume)
            settings.volume = Int(volume.level)
            volumeAlarm.set(after: 3_000) { [weak self] in
                guard let self else { return }
                drawer.set(settings, "display")
            }
        case .answerRtc(let offer):
            offered = (offer, [])
            engine?.run { receiver, now in receiver.fetchIceServers(now: now) }
        case .addCandidate(let candidate):
            if offered != nil { offered?.1.append(candidate) } else { player.add(candidate) }
        case .halt(let code):
            player.stop()
            notice = Words.Display.failed(code)
            direct { $0.pictureGone($1) }
        case .close:
            cast = nil
            offered = nil
            notice = nil
            showsCodeOverCast = false
            isBusy?(false)
            // The last picture stays until the black covers it. The sound does not.
            if isVideoOn { player.pause() } else { player.stop() }
            direct { $0.castEnded($1) }
        }
    }

    // MARK: What the player says

    private func heard(_ event: PlayerEvent) {
        guard let engine, cast != nil else { return }
        switch event {
        case .answer(let generation, let sdp):
            engine.run { receiver, now in receiver.rtcAnswer(now: now, generation: generation, sdp: sdp) }
        case .refused(let generation, let detail):
            engine.run { receiver, now in receiver.rtcRefuse(now: now, generation: generation, detail: detail) }
        case .candidate(let generation, let candidate, let mid, let mline):
            engine.run { receiver, now in
                receiver.rtcCandidate(now: now, generation: generation, candidate: candidate, sdpMid: mid, sdpMlineIndex: mline)
            }
        case .connected(let isUp): engine.run { receiver, now in receiver.rtcConnected(now: now, up: isUp) }
        case .data: engine.run { receiver, now in receiver.playerData(now: now) }
        case .firstPicture: direct { $0.pictureReady($1) }
        case .noPicture:
            cast?.isSoundOnly = true
            direct { $0.soundOnly($1) }
        case .loading: report(.loading)
        case .buffering: report(.buffering)
        case .playing: report(.playing)
        case .paused: report(.paused)
        case .progress(let progress):
            self.progress = progress
            if lastReport == .playing || lastReport == .paused { report(lastReport) }
        case .ended: report(.ended)
        case .failed(let failure, let detail):
            let code: ErrorCode = switch failure {
            case .load: .loadFailed
            case .format: .format
            case .protected: .drm
            case .connection: .rtcFailed
            }
            notice = Words.Display.failed(code)
            direct { $0.pictureGone($1) }
            report(.failed(code: code, detail: detail))
        }
    }

    private func report(_ state: PlayerState) {
        lastReport = state
        let report = PlayerReport(
            load: load, state: state, position: progress.position, duration: progress.duration, live: progress.isLive,
            seekable: progress.canSeek
        )
        engine?.run { receiver, now in receiver.player(now: now, report: report) }
    }

    // MARK: The display

    #if DEBUG
    /// Weather that a test has made up.
    func stage(_ report: WeatherReport) {
        watch.changed = nil
        weather = report
    }

    /// Somebody who does not exist asks to share.
    func stage(question name: String) {
        question = Question(id: Self.staged, name: name, number: nil, until: Date(timeIntervalSinceNow: 120), waiting: 0)
    }
    private static let staged: Int64 = -1
    #endif

    private func direct(_ change: (inout Director, Int64) -> Void) {
        guard let clock = engine?.clock else { return }
        change(&director, clock.now)
        if director.phase != phase { phase = director.phase }
        if director.isVideoOn != isVideoOn {
            isVideoOn = director.isVideoOn
            if !isVideoOn {
                if cast == nil { player.stop() }
                player.forget()
            }
        }
        if let deadline = director.deadline {
            directorAlarm.set(after: deadline - clock.now) { [weak self] in self?.direct { $0.tick($1) } }
        } else {
            directorAlarm.cancel()
        }
    }
}
