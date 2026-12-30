#if canImport(UIKit)
import JavaScriptCore
import Metal
import QuartzCore
import UIKit

/// The living sky on a screen without a browser: the page of the apps in JavaScriptCore, drawn by Metal on a layer. It hears
/// and says what the page in a web view does (`LivingSky` in ContrailSky), and nothing of it happens on the main thread but
/// the turns of the screen.
@MainActor
public final class EngineSky {
    public let view: UIView
    private let plate: Plate
    private var link: CADisplayLink?
    private let work: Work

    /// - Parameters:
    ///   - folder: `engine` of what tools/make.mjs has made.
    ///   - library: its programs in Metal's language, compiled.
    ///   - hear: what the page says.
    ///   - gone: called when it cannot go on, with one word for why and more of them.
    public init?(_ folder: URL, library: MTLLibrary, hear: @escaping @MainActor (String) -> Void, gone: @escaping @MainActor (String, String) -> Void) {
        plate = Plate(frame: CGRect(x: 0, y: 0, width: 640, height: 360))
        view = plate
        plate.isUserInteractionEnabled = false
        plate.accessibilityElementsHidden = true
        work = Work(folder, library: library, layer: plate.plate, hear: { text in Task { @MainActor in hear(text) } }, gone: { why, more in Task { @MainActor in gone(why, more) } })
        plate.sized = { [weak self] size, scale in self?.resize(size, scale) }
    }

    private func resize(_ size: CGSize, _ scale: CGFloat) {
        guard size.width >= 1, size.height >= 1 else { return }
        work.resize(size, scale)
        guard link == nil else { return }
        let next = CADisplayLink(target: Turning { [work] in work.turn() }, selector: #selector(Turning.turn))
        // The scene draws thirty pictures a second, and asks for no more turns than that.
        next.preferredFrameRateRange = CAFrameRateRange(minimum: 24, maximum: 30, preferred: 30)
        next.add(to: .main, forMode: .common)
        link = next
    }

    public func tell(_ order: String) { work.tell(order) }

    /// Ends it, and gives back all that it had as soon as the card is done with it.
    public func close() {
        link?.invalidate()
        link = nil
        plate.sized = nil
        work.close()
    }

    /// What it is doing, for whoever looks into it.
    public var state: String { get async { await work.state() } }

    private final class Turning: NSObject {
        private let then: () -> Void
        init(_ then: @escaping () -> Void) { self.then = then }
        @objc func turn() { then() }
    }

    private final class Plate: UIView {
        override class var layerClass: AnyClass { CAMetalLayer.self }
        var plate: CAMetalLayer { layer as! CAMetalLayer }
        var sized: ((CGSize, CGFloat) -> Void)?
        override func layoutSubviews() {
            super.layoutSubviews()
            sized?(bounds.size, window?.screen.nativeScale ?? traitCollection.displayScale)
        }
    }
}

/// What happens on the queue of the script.
private final class Work: @unchecked Sendable {
    private let queue = DispatchQueue(label: "sh.contrail.sky", qos: .userInitiated), lock = NSLock()
    private let folder: URL, library: MTLLibrary, layer: CAMetalLayer, hear: @Sendable (String) -> Void, gone: @Sendable (String, String) -> Void
    private var machine: Machine?, isOver = false, isBusy = false, early: [String] = [], size: (width: Double, height: Double, scale: Double)?
    private var presenter: Presenter?, last = ""

    init(_ folder: URL, library: MTLLibrary, layer: CAMetalLayer, hear: @escaping @Sendable (String) -> Void, gone: @escaping @Sendable (String, String) -> Void) {
        (self.folder, self.library, self.layer, self.hear, self.gone) = (folder, library, layer, hear, gone)
        layer.device = library.device
        layer.pixelFormat = .bgra8Unorm
        layer.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        layer.framebufferOnly = true
        layer.isOpaque = true
        layer.maximumDrawableCount = 3
    }

    func tell(_ order: String) {
        queue.async { [self] in
            guard !isOver else { return }
            if let machine { machine.inside { $0.call("tell", [order]) } } else { early.append(order) }
        }
    }

    func resize(_ to: CGSize, _ scale: CGFloat) {
        queue.async { [self] in
            guard !isOver else { return }
            let next = (Double(to.width), Double(to.height), Double(scale))
            if let size, size == next { return }
            size = next
            if let machine { machine.inside { $0.call("resize", [next.0, next.1, next.2]) } } else { open(next) }
        }
    }

    private func open(_ size: (Double, Double, Double)) {
        do {
            func file(_ name: String) -> URL { folder.appendingPathComponent(name) }
            let list = try Data(contentsOf: file("programs.json")), card = try Card(device: library.device, library: library, programs: list)
            let machine = try Machine(card: card, script: file("display.js"), queue: queue) { print("sky: \($0)") }
            // It is not asked again: whoever opened this begins anew, or not.
            card.refused = { [weak self] why, more in self?.end(why, more) }
            let presenter = try Presenter(library.device)
            self.presenter = presenter
            machine.shown = { [weak self, weak machine, layer] picture, buffer in
                guard let self, let machine, !self.isOver else { return }
                let side = CGSize(width: picture.width, height: picture.height)
                if layer.drawableSize != side { layer.drawableSize = side }
                guard let drawable = layer.nextDrawable() else { return }
                presenter.lay(picture, before: machine.card.kept, by: machine.before, on: drawable.texture, buffer)
                buffer.present(drawable)
            }
            let land = try Data(contentsOf: file("land.bin"), options: .alwaysMapped), note = try String(contentsOf: file("land.json"), encoding: .utf8)
            self.machine = machine
            machine.inside { $0.call("open", card: true, [String(decoding: list, as: UTF8.self), $0.reads(land), note, $0.ear(hear), size.0, size.1, size.2]) }
            for order in early { machine.inside { $0.call("tell", [order]) } }
            early = []
        } catch {
            isOver = true
            gone("failed", "\(error)")
        }
    }

    private func end(_ why: String, _ more: String) {
        queue.async { [self] in
            guard !isOver else { return }
            isOver = true
            gone(why, more)
        }
    }

    func turn() {
        // A turn that comes while the last one is still at work is left out.
        guard lock.withLock({ if isBusy { return false }; isBusy = true; return true }) else { return }
        queue.async { [self] in
            if !isOver, let machine, machine.waiting < 2 { machine.inside { $0.turn() }; tellPace(machine) } else { pace.leftOut += 1 }
            lock.withLock { isBusy = false }
        }
    }

    private var pace = (since: DispatchTime.now(), turns: 0, leftOut: 0, script: 0.0)
    /// Now and then, for whoever reads the log of a debug build.
    private func tellPace(_ machine: Machine) {
        pace.turns += 1
        let seconds = Double(DispatchTime.now().uptimeNanoseconds - pace.since.uptimeNanoseconds) / 1e9
        guard seconds > 10 else { return }
        #if DEBUG
        print(String(format: "sky: %.1f turns a second, %d left out, the script %.1f ms in each", Double(pace.turns) / seconds, pace.leftOut, (machine.worked.script - pace.script) / Double(pace.turns)))
        #endif
        pace = (.now(), 0, 0, machine.worked.script)
    }

    func close() {
        queue.async { [self] in
            isOver = true
            machine?.shown = { _, _ in }
            machine?.stop()
            machine = nil
            presenter = nil
        }
    }

    func state() async -> String {
        await withCheckedContinuation { done in
            queue.async { [self] in
                guard let machine else { return done.resume(returning: "") }
                let (script, swift) = machine.worked, card = machine.card
                done.resume(returning: String(format: "script %.0f ms, Swift %.0f ms, card %.2f s, %d pipelines in %.1f s", script, swift, card.seconds, card.ready.count, card.ready.seconds))
            }
        }
    }
}
#endif
