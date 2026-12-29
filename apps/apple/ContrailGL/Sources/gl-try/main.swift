// Draws with the sky's engine and no browser, step by step, and leaves pictures and numbers.
//
//   gl-try <folder of tools/make.mjs, with try/engine.metallib> <where the pictures go> triangle
//   gl-try … parts
//   gl-try … each sky …, or pace: what everything that is drawn costs the card
//   gl-try … sky <quality> <width>x<height> <shot@second,shot@second,…> [parts left out]
//   gl-try … pace <quality> <width>x<height> <shot,shot,…> [frames]
import ContrailGL
import Foundation
import ImageIO
import Metal
import UniformTypeIdentifiers

setvbuf(stdout, nil, _IOLBF, 0)
var words = CommandLine.arguments
/// Before any of them: whatever is drawn goes to the card alone, and those that take long are named.
let each = words.count > 3 && words[3] == "each"
if each { words.remove(at: 3) }
let folder = URL(filePath: words[1]), out = URL(filePath: words[2]), what = words[3]
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
func file(_ name: String) -> URL { folder.appending(path: name) }

guard let device = MTLCreateSystemDefaultDevice() else { print("no card"); exit(2) }
let families: [(String, MTLGPUFamily)] = [("apple2", .apple2), ("apple3", .apple3), ("apple5", .apple5), ("apple7", .apple7), ("mac2", .mac2), ("metal3", .metal3)]
print("card: \(device.name), \(families.filter { device.supportsFamily($0.1) }.map(\.0).joined(separator: " "))")
let card = try Card(device: device, library: device.makeLibrary(URL: file("try/engine.metallib")), programs: Data(contentsOf: file("engine/programs.json")))
nonisolated(unsafe) var mistakes = 0
let machine = try Machine(card: card, script: file("try/try.js")) { line in if line.hasPrefix("error") { mistakes += 1; if mistakes > 40 { return } }; print(line) }
if each {
    card.together = 0
    card.each = { name, ms in if ms > 20 || name.hasPrefix("FAILED") { print(String(format: "   %7.1f ms  %@", ms, name)) } }
}
let programs = try String(contentsOf: file("engine/programs.json"), encoding: .utf8)

func save(_ name: String) throws {
    let (width, height, bytes) = card.picture(), row = width * 4
    var upright = [UInt8](repeating: 255, count: bytes.count)
    for y in 0..<height { upright.replaceSubrange((y * row)..<((y + 1) * row), with: bytes[((height - 1 - y) * row)..<((height - y) * row)]) }
    for i in stride(from: 3, to: upright.count, by: 4) { upright[i] = 255 }
    let picture = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: row, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: CGDataProvider(data: Data(upright) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    let to = CGImageDestinationCreateWithURL(out.appending(path: "\(name).png") as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(to, picture, nil)
    CGImageDestinationFinalize(to)
    print("saved \(name).png")
}
func size(_ word: String) -> (Int, Int) { let parts = word.split(separator: "x").compactMap { Int($0) }; return (parts[0], parts[1]) }

func begin(_ quality: String, _ size: (Int, Int), without: String = "") throws {
    let from = Date()
    try machine.queue.sync {
        let land = try Data(contentsOf: file("try/land.bin"), options: .alwaysMapped), note = try String(contentsOf: file("try/land.json"), encoding: .utf8)
        machine.inside { $0.call("begin", card: true, [programs, size.0, size.1, quality, $0.reads(land), note, without]) }
    }
    while true {
        usleep(20000)
        let said = machine.queue.sync { () -> String in var text = ""; machine.inside { text = $0.call("state", [])?.toString() ?? "" }; return text }
        guard let state = try JSONSerialization.jsonObject(with: Data(said.utf8)) as? [String: Any] else { continue }
        if let failed = state["failed"] as? String { print("failed: \(failed)"); exit(1) }
        if state["ready"] as? Bool == true { print("start: \(state["laps"] ?? "")"); break }
        if Date().timeIntervalSince(from) > 900 { print("not ready: \(said)"); exit(1) }
    }
    let (script, swift) = machine.worked
    print(String(format: "ready after %.1f s, script %.0f ms, Swift %.0f ms, %d pipelines in %.1f s", Date().timeIntervalSince(from), script, swift, card.ready.count, card.ready.seconds))
}

switch what {
case "triangle":
    machine.queue.sync { machine.inside { $0.call("triangle", card: true, [programs, 640, 360]) }; card.settle() }
    try save("triangle")
case "parts":
    let wrong = machine.queue.sync { () -> String in var text = "nothing was drawn"; machine.inside { text = $0.call("small", card: true, [programs])?.toString() ?? text }; return text }
    if !wrong.isEmpty { print("error: not as in a browser:\n\(wrong)"); exit(1) }
    print("all small things are as in a browser")
case "sky":
    try begin(words[4], size(words[5]), without: words.count > 7 ? words[7] : "")
    for shot in words[6].split(separator: ",") {
        let parts = shot.split(separator: "@"), from = Date()
        machine.queue.sync { machine.inside { $0.call("draw", [String(parts[0]), parts.count > 1 ? Double(parts[1])! : 0.0]) }; card.settle() }
        print(String(format: "%@ took %.0f ms", String(shot), Date().timeIntervalSince(from) * 1000))
        try save("\(parts[0])")
    }
case "pace":
    try begin(words[4], size(words[5]))
    let frames = words.count > 7 ? Int(words[7])! : 90
    for shot in words[6].split(separator: ",").map(String.init) {
        machine.queue.sync { for i in 0..<20 { machine.inside { $0.call("draw", [shot, Double(i) / 30]) } }; card.settle() }
        var script: [Double] = [], swift: [Double] = []
        let seconds = card.seconds, from = Date(), draws = card.draws
        for i in 0..<frames {
            machine.queue.sync {
                let before = machine.worked
                machine.inside { $0.call("draw", [shot, 20 / 30 + Double(i) / 30]) }
                script.append(machine.worked.script - before.script); swift.append(machine.worked.card - before.card)
                while card.waiting > 2 { usleep(300) }
            }
        }
        card.settle()
        let all = Date().timeIntervalSince(from) * 1000 / Double(frames)
        script.sort(); swift.sort()
        print(String(format: "%@ %@: script %.1f ms in the middle (nine in ten %.1f, worst %.1f), Swift %.1f (%.1f, %.1f), card %.1f, from frame to frame %.1f, %d draws", shot, words[4], script[frames / 2], script[frames * 9 / 10], script.last!, swift[frames / 2], swift[frames * 9 / 10], swift.last!, (card.seconds - seconds) * 1000 / Double(frames), all, (card.draws - draws) / frames))
        try save("pace-\(shot)")
    }
default: print("What is \(what)?"); exit(2)
}
print("mistakes: \(mistakes)")
exit(mistakes > 0 ? 1 : 0)
