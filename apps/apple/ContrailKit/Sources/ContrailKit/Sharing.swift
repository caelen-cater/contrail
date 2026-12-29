import ContrailCore
import Foundation
import Observation

/// What this device puts on displays, from the choice to the end. The apps for iPhone and Mac and the share extension are
/// views of this.
@MainActor @Observable
public final class Sharing {
    public enum Source: Equatable, Sendable {
        case screen, camera, link
        /// Something of this device, by its name.
        case file(String)
        public var isLive: Bool { self == .screen || self == .camera }
    }
    /// Puts something on a display, in place of the cast `takeover` when there is one.
    public typealias Work = @MainActor (_ link: DisplayLink, _ takeover: String?) async throws -> Void

    public let sender: SenderModel
    /// What is on the display from here, or on its way there.
    public private(set) var source: Source?
    /// Something was chosen, and is on its way to the display.
    public private(set) var isStarting = false
    /// What went wrong with what was shown last.
    public var trouble: ShareFailure?
    /// What has just happened to it, when nobody here did it.
    public private(set) var note: SendView.Note?
    /// What was chosen before there was a display to show it on.
    public private(set) var wish: Source?
    /// Told when nothing is sent any more, so that the screen, the camera or the file can be let go.
    @ObservationIgnored public var letGo: (() -> Void)?

    @ObservationIgnored private var last: (source: Source, work: Work)?
    @ObservationIgnored private var turn = 0

    public init(_ sender: SenderModel) { self.sender = sender }

    public var display: DisplayLink? { sender.display }
    /// Whether something from here is on a display.
    public var isOn: Bool { display?.mine != nil }

    // MARK: Getting to a display

    /// Goes to a display. What waits for one is shown there.
    public func reach(_ work: @MainActor (SenderModel) async -> Void) async {
        clear(keepsWish: true)
        await work(sender)
        display?.castEnded = { [weak self] in self?.over($0) }
        if display != nil, let wish {
            self.wish = nil
            if let last, last.source == wish { await start(nil) }
        }
    }

    public func leave() {
        clear(keepsWish: false)
        sender.leave()
    }

    private func clear(keepsWish: Bool) {
        turn += 1
        if !keepsWish { (wish, last) = (nil, nil) }
        (source, trouble, note, isStarting) = (nil, nil, nil, false)
        // What waits for a display is still wanted.
        if wish == nil { letGo?() }
    }

    // MARK: Showing something

    /// Shows something, now or as soon as there is a display.
    public func show(_ source: Source, _ work: @escaping Work) async {
        last = (source, work)
        if display == nil { wish = source } else { await start(nil) }
    }

    public func play(address: String, title: String? = nil) async {
        await show(.link) { link, takeover in try await link.play(address: address, title: title, takeover: takeover) }
    }

    private func start(_ takeover: String?) async {
        guard let last, let link = display else { return }
        turn += 1
        let mine = turn
        (trouble, note, isStarting, source) = (nil, nil, true, last.source)
        do {
            try await last.work(link, takeover)
        } catch {
            guard mine == turn else { return }
            let failure = ShareFailure.from(error)
            if failure.reason != .cancelled { trouble = failure }
            // With somebody else's cast in the way, what was chosen waits for the answer. A file can be tried again.
            if failure.reason != .busy, last.source.isLive { letGo?() }
            source = nil
        }
        if mine == turn { isStarting = false }
    }

    /// The person has agreed to replace what somebody else is showing.
    public func replace() { let sid = trouble?.sid; Task { await start(sid) } }

    /// What was tried last.
    public var tried: Source? { last?.source }
    /// The same file or link once more. A screen or a camera has to be chosen again.
    public func again() { Task { await start(nil) } }

    /// The person has read what went wrong.
    public func dismiss() {
        trouble = nil
        letGo?()
    }

    public func stop() {
        turn += 1
        isStarting = false
        Task {
            do { try await display?.stop() } catch { trouble = .from(error) }
        }
    }

    private func over(_ end: DisplayLink.End) {
        guard !isStarting else { return }
        let wasLive = source?.isLive == true
        source = nil
        if case .failed(let failure) = end, failure.reason != .cancelled, !wasLive {
            trouble = failure
            return
        }
        letGo?()
        switch end {
        case .failed(let failure): if failure.reason != .cancelled { trouble = failure }
        case .replaced: note = .replaced
        case .stopped: note = .stopped
        case .done, .finished: break
        }
    }
}

/// Everything that a screen of a sending device says, as one value. A picture of a scene needs no display.
public struct SendView: Equatable, Sendable {
    public enum Scene: Equatable, Sendable {
        case home, finding, ready
        /// The code that was typed is that of each of these.
        case which([Choice])
        /// Being let in: other people are asked about first, somebody has to press a button there, or a number is typed here.
        case asking, queue, approve(until: Date), number(until: Date)
        case sending, replace(owner: String?)
        case mirror(isHeld: Bool), remote(Playing)
        case trouble(ShareFailure)
    }

    public enum Note: Equatable, Sendable { case replaced, stopped }

    /// A display to choose.
    public struct Choice: Equatable, Identifiable, Sendable {
        public var id: String, name: String
        /// Whether it lets this device in without a code, and whether it is on this network.
        public var isKnown: Bool, isHere: Bool
        public init(id: String, name: String, isKnown: Bool = true, isHere: Bool = false) {
            (self.id, self.name, self.isKnown, self.isHere) = (id, name, isKnown, isHere)
        }
    }

    /// A film, a song or a picture on the display, whoever put it there.
    public struct Playing: Equatable, Sendable {
        public var title: String?
        /// Who shows it, when that is not this device.
        public var owner: String?
        public var state = PlaybackState.playing
        public var position: Int64 = 0, at = Date(), duration: Int64?
        public var isSeekable = true, isLive = false, isPicture = false, isMirror = false
        /// How loud it is, where that can be changed.
        public var level: Int?, isMuted = false
        /// Whether it comes from this device and ends with it.
        public var needsUs = false

        public init(title: String? = nil, duration: Int64? = nil, level: Int? = nil) {
            (self.title, self.duration, self.level) = (title, duration, level)
        }

        public var isRunning: Bool { state != .paused && state != .ended && state != .error }
        /// Whether it can be paused.
        public var moves: Bool { !isPicture && !isMirror && state != .ended }

        /// Where it is at a moment, in milliseconds.
        public func position(at date: Date) -> Int64 {
            guard state == .playing, !isLive else { return position }
            let now = position + Int64(max(0, date.timeIntervalSince(at)) * 1_000)
            return min(now, duration ?? now)
        }
    }

    public var scene = Scene.home
    /// What displays call this device, and what people call it: `iPhone`, `iPad` or `Mac`.
    public var me = "iPhone", device = "iPhone"
    public var site = DisplaySettings.usualSite
    public var display: String?
    public var choices: [Choice] = []
    /// What waits for a display.
    public var wish: Sharing.Source?
    public var source: Sharing.Source?
    /// What the display can show. Everything until it has said so.
    public var modes: [CastMode] = [.mirror, .file, .url]
    /// Whether the display plays the sound of a mirror.
    public var takesSound = true
    public var isConnected = true, hidden: HiddenReason?
    public var note: Note?
    /// A live picture that comes from another part of the app, which only the display can stop.
    public var isElsewhere = false
    /// The app may not use the network, so that displays on it stay hidden.
    public var isNetworkBlocked = false

    public init() {}

    public func can(_ mode: CastMode) -> Bool { modes.contains(mode) }
}

extension Sharing {
    /// - Parameter device: what people call this device.
    public func view(device: String) -> SendView {
        var view = SendView()
        view.me = sender.name
        view.device = device
        view.site = sender.siteName
        view.isNetworkBlocked = sender.isNetworkBlocked
        view.wish = wish
        view.source = source
        view.note = note
        let here = Set(sender.nearby.map(\.receiver))
        view.choices = sender.known.map { .init(id: $0.id, name: $0.name, isHere: here.contains($0.id)) }
            + sender.nearby.filter { $0.compatible && !sender.isKnown($0) }.map { .init(id: $0.receiver, name: $0.name, isKnown: false, isHere: true) }
        guard let link = display else {
            view.scene = if let failure = trouble ?? sender.failure { .trouble(sender.why(failure)) } else if sender.isFinding { .finding }
                else if !sender.several.isEmpty { .which(sender.several) } else { .home }
            return view
        }
        view.display = link.name
        view.isConnected = link.isConnected || link.ended != nil
        if let can = link.capabilities {
            view.modes = can.modes
            view.takesSound = can.audio.contains("opus")
        }
        view.hidden = link.status?.hidden
        view.isElsewhere = link.mine?.isElsewhere == true
        view.scene = scene(link)
        return view
    }

    private func scene(_ link: DisplayLink) -> SendView.Scene {
        if let failure = link.ended ?? trouble { return failure.reason == .busy ? .replace(owner: failure.owner) : .trouble(sender.why(failure)) }
        switch link.approval {
        case .waiting: return link.capabilities == nil ? .asking : .ready
        case .queued: return .queue
        case .asking(let number, let until): return number ? .number(until: until) : .approve(until: until)
        case .accepted: break
        }
        if isStarting { return .sending }
        if let mine = link.mine, mine.mode == .mirror { return .mirror(isHeld: mine.isHeld) }
        guard let status = link.status, let session = link.session else { return .ready }
        var playing = SendView.Playing(title: status.media?.title, duration: status.media?.duration)
        playing.owner = link.mine == nil ? session.ownerName : nil
        playing.state = status.state
        playing.position = status.media?.position ?? 0
        playing.at = link.statusAt
        playing.isSeekable = status.media?.seekable ?? false
        playing.isLive = status.media?.live ?? false
        playing.isPicture = status.media?.mime?.hasPrefix("image/") == true
        playing.isMirror = session.mode == .mirror
        if link.capabilities?.volume == true { (playing.level, playing.isMuted) = (Int(status.volume.level), status.volume.muted) }
        playing.needsUs = link.mine?.mode == .file
        return .remote(playing)
    }
}
