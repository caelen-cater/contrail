// The page of the living sky in a window of its own, for scripts/try-window.sh: it says everything that the page says, and is
// there in two minutes, where the apps take twenty.
import AppKit
import WebKit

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
var isMarked = false
/// What helps to find out why nothing comes.
let questions = [
    "return JSON.stringify([location.href, document.readyState, innerWidth, innerHeight, devicePixelRatio, document.visibilityState, document.querySelector('.sky-scene-box')?.dataset])",
    "return `the port: ${typeof fromTheApp}, scripts: ${[...document.scripts].map(script => `${script.type} ${script.src}`)}, origin: ${origin}, ${isSecureContext ? 'secure' : 'not secure'}, ratio: ${Object.keys(Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio') ?? { none: 0 })}`",
    "webkit.messageHandlers.sky.postMessage('straight from the page'); return 'sent something'",
    "return await fetch('/page.js').then(answer => `fetched ${answer.status}`, error => `fetch: ${error}`)",
    "return await import('/page.js').then(() => 'page.js is there', error => `page.js: ${error} ${error.stack}`)",
    "return await new Promise(done => { const { port1, port2 } = new MessageChannel(); port2.onmessage = ({ data }) => done(data); port1.postMessage('through a port'); setTimeout(() => done('nothing through a port'), 1500) })",
    "return await new Promise(done => { addEventListener('message', ({ ports, data }) => done(`${data} with ${ports.length}`)); postMessage('a message', '*', [new MessageChannel().port2]); setTimeout(() => done('no message'), 1500) })",
    "return await import('/scene/scene.js').then(() => 'scene.js is there', error => `scene.js: ${error} ${error.stack}`)",
]
/// Three squares that a screen has to show: one of the page, one that a canvas draws by itself, and one by the graphics card. And what the sky's own canvases are.
let marks = """
    const box = document.body.appendChild(Object.assign(document.createElement('div'), { style: 'position:fixed;left:40px;top:40px;z-index:9;display:flex;gap:20px' }));
    box.append(Object.assign(document.createElement('div'), { style: 'width:80px;height:80px;background:#f33' }));
    const flat = box.appendChild(Object.assign(document.createElement('canvas'), { width: 80, height: 80 })), pen = flat.getContext('2d'); pen.fillStyle = '#3f3'; pen.fillRect(0, 0, 80, 80);
    const card = box.appendChild(Object.assign(document.createElement('canvas'), { width: 80, height: 80 })), gl = card.getContext('webgl2', { alpha: false });
    const draw = () => { gl.clearColor(1, 1, 0.2, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(draw) }; draw();
    return JSON.stringify([...document.querySelectorAll('#sky canvas')].map(one => { const at = one.getBoundingClientRect(), style = getComputedStyle(one); return [one.className, one.width, one.height, at.width, at.height, style.opacity, style.visibility, style.zIndex, one.style.cssText] }))
    """
Task { @MainActor in
    try? await Task.sleep(for: .seconds(4))
    for question in questions { say("asked: " + (await sky.ask(question))) }
    while Date().timeIntervalSince(began) < seconds {
        try? await Task.sleep(for: .seconds(10))
        say("asked: " + (await sky.ask(questions[0])))
        if Date().timeIntervalSince(began) > seconds - 25, !isMarked {
            isMarked = true
            say("asked: " + (await sky.ask(marks)))
        }
    }
    // What WebKit itself says that it shows
    if words.count > 4, let web = sky.view.subviews.first as? WKWebView, let picture = try? await web.takeSnapshot(configuration: nil), let data = picture.tiffRepresentation {
        try? NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])?.write(to: URL(filePath: words[4]))
    }
    exit(0)
}
app.run()
