// The page of the living sky in a window of its own, for scripts/try-window.sh: it says everything that the page says, and is
// there in two minutes, where the apps take twenty.
import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
let words = CommandLine.arguments, folder = URL(filePath: words[1]), seconds = Double(words[2]) ?? 60
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 720), styleMask: [.borderless], backing: .buffered, defer: false)
let began = Date()
@MainActor func say(_ text: String) { print(String(format: "%6.2f  ", Date().timeIntervalSince(began)) + text) }
let sky = SkyWindow(folder, hear: { say(String($0.prefix(700))) }, gone: { say("GONE: \($0), \($1)") })
sky.view.frame = window.contentLayoutRect
window.contentView = sky.view
window.orderFrontRegardless()
let world = SkyWorld(place: SIMD2(52.37, 4.9), weather: .init(code: 2, cloud: 48, celsius: 14), outlook: .ground, hour: 17.6)
sky.tell(SkyOrder(do: "run", on: true, width: 1280).text)
sky.tell(SkyOrder(do: "begin", world: SkyOrder.World(world, now: Date(), wish: words.count > 3 ? SkyStage.Wish(rawValue: words[3]) : nil), panes: [], forced: words.count > 3 && words[3] == "living").text)
Task { @MainActor in
    while Date().timeIntervalSince(began) < seconds {
        try? await Task.sleep(for: .seconds(10))
        say("asked: " + (await sky.ask("return JSON.stringify([location.href, document.readyState, innerWidth, innerHeight, devicePixelRatio, document.visibilityState, performance.getEntriesByType('resource').length, document.querySelector('.sky-scene-box')?.dataset])")))
    }
    exit(0)
}
app.run()
