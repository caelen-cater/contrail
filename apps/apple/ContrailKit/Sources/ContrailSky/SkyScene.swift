#if canImport(MetalKit)
import MetalKit
import Observation

/// The living sky behind a home screen. It follows the real day: a new sky every other second, and an aircraft's step in
/// every frame. Whoever shows it says what the world is like and is told what the sky looks like behind the words.
@MainActor @Observable
public final class SkyScene: NSObject {
    /// What the painted sky looks like. Nothing until something has been painted.
    public private(set) var look: SkyLook?
    /// Whether there is a whole sky to be seen.
    public private(set) var isThere = false
    /// The colours of the hour from the top of the picture to its foot, for the moment before the first sky.
    public private(set) var backdrop: [SIMD3<Double>] = []

    @ObservationIgnored public var panes: [SkyPane] = [] { didSet { if panes != oldValue { wake() } } }
    /// Whether anything moves. A sky that stands still is painted again every minute.
    @ObservationIgnored public var moves = true { didSet { if moves != oldValue { wake() } } }

    @ObservationIgnored private var world = SkyWorld()
    /// Holds the sky's clock there, so that a picture can be taken twice.
    @ObservationIgnored private var frozenAt: Double?
    @ObservationIgnored private var painter: Painter?
    @ObservationIgnored private var isMaking = false
    @ObservationIgnored private weak var view: MTKView?
    @ObservationIgnored private let traffic = Traffic()
    @ObservationIgnored private var drift = Drift()
    @ObservationIgnored private var shown: [Moment?] = [nil, nil, nil]
    @ObservationIgnored private var old = 0
    @ObservationIgnored private var fresh = 0
    @ObservationIgnored private var fade: (from: Double, span: Double)?
    @ObservationIgnored private var job: Job?
    @ObservationIgnored private var nextAt = 0.0
    /// Rows that the graphics card paints in its share of a frame, as it has turned out.
    @ObservationIgnored private var strip = 48.0
    /// What is changing slowly: the weather goes over to a new report in a minute and a half.
    @ObservationIgnored private var easing: (from: Sky, since: Double, until: Double)?
    @ObservationIgnored private var lastSky: Sky?

    /// How long each sky serves, and the time the graphics card may take for one in every frame, in seconds.
    private static let span = 2.0, stillEvery = 60.0, share = 0.007
    /// The rows of a painted sky, at most, on a display of 16 to 9.
    private static let finest = 1080.0

    private struct Job {
        var slot: Int, moment: Moment, width: Int, height: Int, numbers: [SIMD4<Float>], rows = 0, began: Double
        var isRead = false
    }

    public init(_ world: SkyWorld = SkyWorld(), frozenAt: Double? = nil) {
        super.init()
        self.frozenAt = frozenAt
        set(world)
    }

    public func set(_ world: SkyWorld, frozenAt: Double? = nil) {
        if let frozenAt { self.frozenAt = frozenAt }
        let isSame = world.hour == self.world.hour && world.place == self.world.place && world.weather == self.world.weather
        // An owner who names another place wants to see it now. The weather of the same place comes slowly.
        if let lastSky, !isSame, world.place == self.world.place, world.hour == self.world.hour, moves, self.frozenAt == nil {
            easing = (lastSky, clock, clock + 90)
        } else if !isSame {
            easing = nil
            nextAt = 0
        }
        self.world = world
        if look == nil || backdrop.isEmpty {
            let colours = Colours(Sky(world))
            backdrop = [colours.sky[4], colours.sky[3], colours.sky[2], colours.sky[1], colours.sky[0], colours.ground]
        }
        if !isSame { wake() }
    }

    private var clock: Double { frozenAt ?? Date().timeIntervalSince1970 - SkyClock.epoch }
    private var time: Double { CACurrentMediaTime() }

    func attach(_ view: MTKView) {
        self.view = view
        guard let device = view.device, painter == nil, !isMaking else { return }
        isMaking = true
        let format = view.colorPixelFormat
        Task {
            let made = await Task.detached(priority: .userInitiated) { () -> Painter? in
                do { return try Painter(device, display: format) } catch {
                    print("sky: \(error)")
                    return nil
                }
            }.value
            isMaking = false
            painter = made
            wake()
        }
    }

    /// Draws again, where nothing moves by itself.
    private func wake() { view?.isPaused = false }

    // MARK: Skies

    /// The sky at a moment of its clock, with a change of the weather on its way.
    private func moment(at t: Double, aspect: Double, _ shapes: Shapes) -> Moment {
        var at = world
        if frozenAt == nil { at.now = Date(timeIntervalSince1970: t + SkyClock.epoch) }
        var sky = Sky(at, aspect: aspect)
        if let (from, since, until) = easing {
            if t < until, t >= since {
                let part = (t - since) / (until - since)
                sky.cover = mix(from.cover, sky.cover, part)
                sky.closed = mix(from.closed, sky.closed, part)
                sky.high = mix(from.high, sky.high, part)
                sky.rain = mix(from.rain, sky.rain, part)
                sky.snow = mix(from.snow, sky.snow, part)
                sky.fog = mix(from.fog, sky.fog, part)
                sky.storm = mix(from.storm, sky.storm, part)
                sky.wind = mix(from.wind, sky.wind, part)
            } else if t >= until { easing = nil }
        }
        lastSky = sky
        return Moment(sky, at: t, aspect: aspect, drift: &drift, shapes: shapes)
    }

    private func plan(_ painter: Painter, _ size: CGSize, lead: Double) {
        let slot = [0, 1, 2].first { $0 != old && $0 != fresh } ?? 0
        let least = (size.height / 2).rounded(.up), most = max(least, min(size.height, (Self.finest * sqrt(16 / 9 * size.height / size.width)).rounded()))
        let height = Int(frozenAt == nil ? most : size.height), width = max(2, Int((Double(height) * size.width / size.height).rounded()))
        let moment = moment(at: clock + (frozenAt == nil ? lead : 0), aspect: size.width / size.height, painter.shapes)
        painter.begin(slot, width: width, height: height)
        job = Job(slot: slot, moment: moment, width: width, height: height, numbers: moment.packed(width: width, height: height), began: time)
    }

    /// Paints some more rows of the sky in the making, and its copies after the last.
    private func paint(_ painter: Painter, _ size: CGSize, _ commands: any MTLCommandBuffer) {
        guard var it = job, it.rows < it.height else { return }
        // Until there is a sky, there is nothing that a long frame could hold up.
        let rows = min(it.height - it.rows, isThere && frozenAt == nil ? max(4, Int(strip)) : max(120, Int(strip) * 2))
        painter.paint(it.slot, it.rows..<it.rows + rows, it.numbers, commands)
        it.rows += rows
        let isWhole = it.rows == it.height, slot = it.slot
        let tiny = isWhole ? painter.finish(slot, spread: Painter.spread(width: size.width, height: size.height), commands) : nil
        job = it
        nonisolated(unsafe) let read = tiny
        commands.addCompletedHandler { [weak self] done in
            let took = done.gpuEndTime - done.gpuStartTime
            let pixels = read.map { Array(UnsafeRawBufferPointer(start: $0.contents(), count: $0.length)) }
            Task { @MainActor in self?.painted(rows, took, slot, pixels) }
        }
    }

    private func painted(_ rows: Int, _ took: Double, _ slot: Int, _ tiny: [UInt8]?) {
        // The foot of a sky costs several times its top, so this follows quickly.
        if took > 0 { strip = min(400, max(4, strip * min(2, max(0.4, Self.share / took * Double(rows) / strip)))) }
        guard let tiny, job?.slot == slot, let moment = job?.moment else { return }
        job?.isRead = true
        let seen = moment.look(tiny, width: Painter.tiny.width, height: Painter.tiny.height)
        if look == nil { look = seen }
        pending = seen
        wake()
    }
    @ObservationIgnored private var pending: SkyLook?

    /// The finished sky comes in over the one in front.
    private func promote() {
        guard let it = job, it.isRead, fade == nil else { return }
        let isFirst = !isThere
        shown[it.slot] = it.moment
        old = isFirst ? it.slot : fresh
        fresh = it.slot
        job = nil
        // A computer that needs long for a sky shows each for longer.
        let span = moves ? max(Self.span, min(8, (time - it.began) * 1.2)) : 2.6
        if !isFirst, frozenAt == nil { fade = (time, span) }
        nextAt = moves ? 0 : time + Self.stillEvery
        if let pending, pending != look { look = pending }
        isThere = true
    }

    // MARK: Frames

    func draw(_ view: MTKView) {
        guard let painter, view.drawableSize.width > 1, view.drawableSize.height > 1, let commands = painter.queue.makeCommandBuffer() else { return }
        let size = view.drawableSize, now = time
        if let running = fade, now >= running.from + running.span { fade = nil }
        promote()
        let isDone = frozenAt != nil && isThere
        if job == nil, !isDone, now >= nextAt { plan(painter, size, lead: moves ? (isThere ? Self.span * 2 : 0.3) : 2.6) }
        paint(painter, size, commands)
        if isThere, let was = shown[old], let is_ = shown[fresh], let target = view.currentRenderPassDescriptor, let pass = commands.makeRenderCommandEncoder(descriptor: target) {
            show(painter, pass, was, is_, size, now)
            pass.endEncoding()
            if let drawable = view.currentDrawable { commands.present(drawable) }
        }
        commands.commit()
        // Where nothing moves and nothing is on its way, nothing is drawn.
        if job == nil, fade == nil, isThere, !moves || frozenAt != nil {
            view.isPaused = true
            if frozenAt == nil {
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(max(1, (self?.nextAt ?? 0) - now)))
                    self?.wake()
                }
            }
        }
    }

    private func show(_ painter: Painter, _ pass: any MTLRenderCommandEncoder, _ was: Moment, _ fresh: Moment, _ size: CGSize, _ now: Double) {
        let part = fade.map { clamp((now - $0.from) / $0.span) } ?? 1, width = Double(size.width), height = Double(size.height)
        let isMoving = moves && frozenAt == nil, t = isMoving ? clock : fresh.t
        // The camera is where the two skies say, between them.
        let bearing = (was.sky.bearing + half(fresh.sky.bearing - was.sky.bearing) * part) * radian, turn = Vector2(cos(bearing), sin(bearing))
        func numbers(_ moment: Moment, _ turn: Vector2, _ t: Double) -> [String: [SIMD4<Float>]] {
            Frame.numbers(was, moment, mix: part, turn: turn, t: t, width: Int(size.width), height: Int(size.height))
        }
        var flights: [(Ribbons, [String: [SIMD4<Float>]])] = []
        if isMoving {
            flights = [(fresh.flights(traffic, at: t, turn: turn, width: width, height: height, blinks: true), numbers(fresh, turn, t))]
        } else {
            // A still picture has the trails of its own moment, and they fade with it.
            if part < 1 {
                flights.append((was.flights(traffic, at: was.t, turn: was.sky.turn, width: width, height: height, seen: 1 - part, blinks: false), numbers(was, was.sky.turn, was.t)))
            }
            flights.append((fresh.flights(traffic, at: fresh.t, turn: fresh.sky.turn, width: width, height: height, seen: part, blinks: false), numbers(fresh, fresh.sky.turn, fresh.t)))
        }
        var all = numbers(fresh, turn, t)
        if let falls = fresh.falls { all.merge(Falling.numbers(falls, fresh.sky, t: t, moves: isMoving, width: width, height: height)) { $1 } }
        let scale = view.map { size.width / max(1, $0.bounds.width) } ?? 1
        painter.show(
            pass, old: old, fresh: self.fresh, numbers: all, falls: fresh.falls, flights: flights,
            panes: panes.map { pane in
                let frame = CGRect(
                    x: pane.frame.minX * scale, y: size.height - pane.frame.maxY * scale, width: pane.frame.width * scale, height: pane.frame.height * scale
                )
                return (frame, Double(min(pane.radius, pane.frame.width / 2, pane.frame.height / 2) * scale), pane.opacity)
            }
        )
    }
}
#endif
