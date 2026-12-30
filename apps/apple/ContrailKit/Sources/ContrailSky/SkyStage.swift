import Foundation
import Observation

/// The sky behind a screen of the app. A finished picture is there at once, on every device. Where the device can draw it,
/// the living sky of `sky/` comes out from behind the picture after a while, and goes behind it again when it cannot be kept
/// up. `SkyView` shows it.
@MainActor @Observable
public final class SkyStage {
    /// Which finished pictures.
    public enum Pack: Sendable {
        /// Those of a display, for every weather and from two places.
        case display
        /// The quiet skies of the page that sends, for screens that are not the home screen of a display. They never move.
        case quiet
    }

    /// What a test wants to see: a sky that is drawn with whatever there is, one that is never tried, or one on a system that has been
    /// told to move less, as rented Macs are.
    public enum Wish: String, Sendable { case living, pictures, moving }

    /// Opens a living sky.
    ///
    /// - Parameters:
    ///   - hear: what it says, as JSON.
    ///   - gone: called when it has ended by itself, with one word for why (`lost`, `failed`) and more of them.
    public typealias Opening = @MainActor (_ hear: @escaping @MainActor (String) -> Void, _ gone: @escaping @MainActor (String, String) -> Void) -> (any LivingSky)?

    /// How it knows the time, and how it waits. A test has a clock of its own.
    struct Pace: Sendable {
        /// Seconds since 1970.
        var now: @MainActor @Sendable () -> Double = { Date().timeIntervalSince1970 }
        var sleep: @MainActor @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    }

    /// What the sky on the screen is like. Nothing while there is none.
    public private(set) var look: SkyLook?
    /// The finished picture. Nothing once the living sky has come out from behind it.
    public private(set) var picture: SkyPicture?
    /// Whether the living sky is what is seen, or is just coming out from behind the picture.
    public private(set) var isLiving = false
    public private(set) var living: (any LivingSky)?
    /// What the sky is, and why, for whoever looks into it.
    public private(set) var said = ""
    /// The page's own words about how it is doing, the newest last.
    @ObservationIgnored public private(set) var notes: [String] = []

    /// What stands in front of the sky.
    public var panes: [SkyPane] = [] {
        didSet { if panes != oldValue { living?.tell(SkyOrder(do: "panes", width: size.width, panes: panes.map(SkyOrder.Pane.init)).text) } }
    }

    @ObservationIgnored public var wish: Wish?
    @ObservationIgnored private var world = SkyWorld()
    private let pack: Pack, painter: any SkyPainter, judge: (any SkyJudge)?, opening: Opening?, pace: Pace
    /// Points wide and high, and pixels to a point.
    @ObservationIgnored private var size = (width: 0.0, height: 0.0, scale: 1.0)
    @ObservationIgnored private var isThere = false
    @ObservationIgnored private var isFront = true
    @ObservationIgnored private var isHeld = false
    @ObservationIgnored private var painting: Task<Void, Never>?
    @ObservationIgnored private var trying: Task<Void, Never>?
    @ObservationIgnored private var fading: Task<Void, Never>?
    @ObservationIgnored private var letting: Task<Void, Never>?
    /// Counts the pictures, so that one that took long does not take the place of a later one.
    @ObservationIgnored private var turn = 0
    /// Whether it was tried before, and how often it went wrong in a way that may pass.
    @ObservationIgnored private var hasTried = false
    @ObservationIgnored private var losses = 0
    /// How often the card could not keep up.
    @ObservationIgnored private var poor = 0
    /// Whether the picture is just coming back.
    @ObservationIgnored private var isLeaving = false
    /// When it came out from behind the picture.
    @ObservationIgnored private var since: Double?
    /// What it has said of the graphics card, and of how it is doing.
    @ObservationIgnored private var card: String?
    @ObservationIgnored private var step = ""
    @ObservationIgnored private var cost = 0.0
    /// What the living sky looks like while the picture is still in front of it.
    @ObservationIgnored private var ahead: SkyLook?

    /// Why there will be no living sky for as long as the app runs, on any of its screens.
    private static var never: String?

    /// Seconds in which the living sky comes out from behind the picture, and in which the picture comes back.
    static let over = 1.5, back = 0.5
    /// The first seconds belong to whoever has just opened the app, and to the code on the display. After the screen has been
    /// away, for a cast, somebody may well show the next thing at once.
    private static let arrive = 4.0, again = 20.0
    /// How long it may take until there is something to see, most of which is making the shaders, and until it says anything at all.
    private static let patience = 90.0, hello = 25.0
    /// Below the minute after which the scene itself lets go of what it has.
    private static let still = 45.0
    private static let proven = 600.0, mostLosses = 3, mostPoor = 2

    init(_ pack: Pack, painter: any SkyPainter, judge: (any SkyJudge)?, pace: Pace, opens: Opening?) {
        self.pack = pack
        self.painter = painter
        self.judge = judge
        self.pace = pace
        opening = pack == .quiet ? nil : opens
        if pack == .quiet { (world.weather, world.outlook) = (.quiet, .ground) }
    }

    // MARK: What the screens say

    public func set(_ next: SkyWorld) {
        var next = next
        if pack == .quiet { (next.weather, next.outlook) = (.quiet, .ground) }
        guard next != world else { return }
        world = next
        living?.tell(SkyOrder(do: "world", world: told).text)
        if isThere, isFront { paint() }
    }

    /// - Parameter scale: how many pixels there are to a point.
    public func resize(width: Double, height: Double, scale: Double) {
        guard width >= 1, height >= 1, (width, height, scale) != size else { return }
        size = (width, height, scale)
        // The living sky finds out by itself that it has another size.
        if isThere, isFront { paint() }
    }

    /// The screen with the sky has come, or has gone: then nothing of it is kept but this.
    public func show(_ on: Bool) {
        guard on != isThere else { return }
        isThere = on
        if on {
            if isFront { paint() }
        } else {
            painting?.cancel()
            drop()
            turn += 1
            picture = nil
            look = nil
        }
    }

    /// Whether the app is what is on the display. Of what it does not show it keeps one picture.
    public func front(_ on: Bool) {
        guard on != isFront else { return }
        isFront = on
        if on {
            if isThere { paint() }
        } else {
            painting?.cancel()
            // The system may take the graphics card away at any time from now on.
            if living != nil, picture == nil { Task { await compose() } }
            drop()
        }
    }

    /// Leaves the sky as it is while nobody sees it, or while something else lies over the app.
    public func hold(_ on: Bool) {
        guard on != isHeld else { return }
        isHeld = on
        // A sky that is only being tried behind the picture begins again later.
        if on, !isLiving { return drop() }
        living?.tell(SkyOrder(do: "run", on: !on).text)
        letting?.cancel()
        guard on else {
            if isLiving { picture = nil }
            return attempt()
        }
        // The system may be about to take a picture of the app, or to take the graphics card away.
        if picture == nil { Task { await compose() } }
        // What stands still for long is as good as a picture, and takes a lot more memory.
        letting = Task { [weak self, pace] in
            guard (try? await pace.sleep(Self.still)) != nil else { return }
            self?.leave("rest", "nobody sees it")
        }
    }

    /// Something that the judge goes by has changed: the battery, the heat, or what a person has asked for.
    public func reconsider() {
        guard isThere, isFront, !isHeld, wish != .living else { return }
        if living != nil, let why = judge?.notNow(moves: wish == .moving) { leave("rest", why) } else { attempt() }
    }

    /// The system has no memory left.
    public func isShort() { if living != nil { leave("memory", "the system has none left") } }

    /// What the sky will be like before there is a picture, for words that are there first.
    public var guess: SkyLook { .guess(sunHeight: moment.sun.height) }

    private var now: Date { Date(timeIntervalSince1970: pace.now()) }
    private var moment: SkyMoment { world.moment(at: now) }

    // MARK: The finished pictures

    /// Now, and on every minute, together with the digits of the clock.
    private func paint() {
        painting?.cancel()
        painting = Task { [weak self, pace] in
            while !Task.isCancelled {
                guard let self else { return }
                if isLiving { look?.sunHeight = moment.sun.height } else { await compose() }
                if Task.isCancelled { return }
                if wish != .living, living != nil, let why = judge?.notNow(moves: wish == .moving) { leave("rest", why) } else { attempt() }
                let wait = 60 - pace.now().truncatingRemainder(dividingBy: 60) + 0.025
                do { try await pace.sleep(wait) } catch { return }
            }
        }
    }

    private func compose() async {
        guard size.width > 0 else { return }
        turn += 1
        let mine = turn, moment = moment, last = picture
        let next = await painter.paint(moment, width: size.width, height: size.height, scale: size.scale, last: last)
        guard mine == turn else { return }
        guard let found = next ?? last else {
            // The colours of the hour are behind the words then, and they wear the ink for those.
            if !isLiving { look = .guess(sunHeight: moment.sun.height) }
            return
        }
        if next != nil { picture = found }
        if !isLiving {
            var seen = found.look
            seen.sunHeight = moment.sun.height
            if look != seen { look = seen }
        }
    }

    // MARK: The living sky

    /// Opens it when there is time for it and nothing speaks against it.
    private func attempt() {
        guard isThere, isFront, !isHeld, living == nil, trying == nil, wish != .pictures, let opening else { return }
        // Another screen of the app may have found that out before this one.
        if let never = Self.never { return tell("finished pictures, because \(never)") }
        trying = Task { [weak self, pace] in
            do {
                try await pace.sleep(self?.hasTried == true ? Self.again : Self.arrive)
                guard let self, picture != nil else {
                    self?.trying = nil
                    return
                }
                if wish != .living, let judge {
                    Self.never = judge.never()
                    if let why = Self.never ?? judge.notNow(moves: wish == .moving) {
                        trying = nil
                        return tell("finished pictures, because \(why)")
                    }
                }
                hasTried = true
                guard begin(opening) else {
                    trying = nil
                    return
                }
                try await pace.sleep(Self.hello)
                if card == nil { return leave("failed", "its page does not answer") }
                try await pace.sleep(wish == .living ? 10 * Self.patience : Self.patience)
                if !isLiving { leave("slow", "nothing to see after \(Int(Self.patience)) s") }
            } catch {}
        }
    }

    private func begin(_ opening: Opening) -> Bool {
        (card, step, cost, notes) = (nil, "", 0, [])
        guard let opened = opening({ [weak self] in self?.hear($0) }, { [weak self] in self?.leave($0, $1) }) else {
            Self.never = "nothing here can draw it"
            return false
        }
        opened.tell(SkyOrder(do: "run", on: !isHeld, width: size.width).text)
        opened.tell(SkyOrder(do: "begin", world: told, panes: panes.map(SkyOrder.Pane.init), forced: wish == .living).text)
        living = opened
        return true
    }

    private var told: SkyOrder.World { SkyOrder.World(world, now: now, wish: wish) }

    /// A sky of the plainest step has fewer pixels than the finished picture, and looks worse up close.
    private var isPlain: Bool { wish != .living && step == "least" }
    private static let plain = "this device only manages the plainest step"

    private func hear(_ text: String) {
        guard living != nil, let word = try? JSONDecoder().decode(SkyWord.self, from: Data(text.utf8)) else { return }
        switch word.what {
        case "here":
            card = word.card ?? ""
            note("\(card ?? ""), about \(Int(word.cost ?? 0)) ms for a frame")
        case "note":
            (step, cost) = (word.step ?? step, word.cost ?? cost)
            note("\(word.mode ?? "making it"), step \(step), \(cost) ms\(word.pace.map { $0 > 0 ? ", a picture every \(Int($0)) ms" : "" } ?? "")")
            if isLiving, isPlain { leave("plain", Self.plain) }
        case "look":
            guard let seen = word.look?.seen(sunHeight: moment.sun.height) else { return }
            if !isLiving { ahead = seen } else if look != seen { look = seen }
        case "shown":
            if isPlain { return leave("plain", Self.plain) }
            guard !isLiving else { return }
            isLiving = true
            since = pace.now()
            if let ahead { look = ahead }
            tell("living, step \(step), \(cost) ms of the graphics card for a frame")
            fading?.cancel()
            fading = Task { [weak self, pace] in
                // Nobody sees the picture any more once this is over.
                guard (try? await pace.sleep(Self.over + 0.1)) != nil, let self, isLiving else { return }
                turn += 1
                picture = nil
            }
        case "gone": leave(word.why ?? "failed", word.detail ?? "")
        case "trouble": note(word.detail ?? "")
        default: break
        }
    }

    /// The living sky has to go. The picture of this moment comes first, and then it is closed behind it.
    private func leave(_ why: String, _ detail: String) {
        guard living != nil, !isLeaving else { return }
        tell("finished pictures again, \(why)\(detail.isEmpty ? "" : ": \(detail)")")
        // One that has kept up for a while was stopped by something else that keeps the card busy, and is tried again.
        let isProven = since.map { pace.now() - $0 > Self.proven } ?? false
        switch why {
        case "software", "webgl", "halffloat", "failed": Self.never = "it was tried: \(why)\(detail.isEmpty ? "" : ", \(detail)")"
        // Something else may have kept the card busy just then, so it takes two of these.
        case "plain", "slow":
            if isProven { break }
            poor += 1
            if poor < Self.mostPoor { break }
            // In other weather it may manage more than the plainest step, the next time that the app is started.
            Self.never = why == "slow" ? "it was too slow" : detail
            if why == "slow" { judge?.isTooSlow() }
        case "lost", "memory":
            losses = isProven ? 1 : losses + 1
            if losses >= Self.mostLosses { Self.never = "it was lost \(losses) times" }
        default: break
        }
        guard isLiving else { return drop() }
        isLeaving = true
        fading?.cancel()
        fading = Task { [weak self, pace] in
            await self?.compose()
            guard let self, !Task.isCancelled else { return }
            isLiving = false
            if var seen = picture?.look {
                seen.sunHeight = moment.sun.height
                look = seen
            }
            guard (try? await pace.sleep(Self.back + 0.1)) != nil else { return }
            drop()
        }
    }

    private func drop() {
        for task in [trying, fading, letting] { task?.cancel() }
        trying = nil
        isLeaving = false
        guard let was = living else { return }
        living = nil
        ahead = nil
        since = nil
        isLiving = false
        was.close()
        if isThere, isFront, picture == nil { paint() }
    }

    private func tell(_ what: String) {
        guard what != said else { return }
        said = what
        note(what)
    }

    private func note(_ what: String) {
        notes = notes.suffix(19) + [what]
        #if DEBUG
        print("sky: \(what)")
        #endif
    }

    /// For a test, which begins as the app does.
    static func forget() { never = nil }
}

/// Mixes finished pictures.
protocol SkyPainter: Sendable {
    /// The sky of a moment for a display of this size, or nothing if `last` still shows it, or if there are no pictures.
    func paint(_ moment: SkyMoment, width: Double, height: Double, scale: Double, last: SkyPicture?) async -> SkyPicture?
}
