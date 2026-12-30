// Draws with the sky's engine and no browser, step by step, and leaves pictures and numbers.
//
//   gl-try <folder of tools/make.mjs, with try/engine.metallib> <where the pictures go> triangle
//   gl-try … parts
//   gl-try … film <quality> <width>x<height> <shot> [<seconds>]      every picture of it, thirty a second
//   gl-try … page <width>x<height> <view>:<code>,<cloud>,<wind>:<hour> [<seconds>]     the whole page of a display, as an Apple TV runs it
//   gl-try … nojit page …, or any other: without a compiler for JavaScript, which Apple TV has not
//   gl-try … but ground+trees_found sky …: without what these programs draw
//   gl-try … each sky …, or pace: what everything that is drawn costs the card
//   gl-try … sky <quality> <width>x<height> <shot@second,shot@second,…> [parts left out]
//   gl-try … pace <quality> <width>x<height> <shot,shot,…> [frames]
import ContrailGL
import Foundation
import ImageIO
import Metal
import UniformTypeIdentifiers

setvbuf(stdout, nil, _IOLBF, 0)
var words = CommandLine.arguments, each = false, leavesOut: Set<String> = []
// What may stand before the others, in any order.
prefixes: while words.count > 4 {
    switch words[3] {
    case "each": each = true
    case "nojit": setenv("JSC_useJIT", "0", 1)
    case "but": leavesOut = Set(words.remove(at: 4).split(separator: "+").map { $0.replacingOccurrences(of: "_", with: " ") })
    default: break prefixes
    }
    words.remove(at: 3)
}
let folder = URL(filePath: words[1]), out = URL(filePath: words[2]), what = words[3]
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
func file(_ name: String) -> URL { folder.appending(path: name) }

guard let device = MTLCreateSystemDefaultDevice() else { print("no card"); exit(2) }
let families: [(String, MTLGPUFamily)] = [("apple2", .apple2), ("apple3", .apple3), ("apple5", .apple5), ("apple7", .apple7), ("mac2", .mac2), ("metal3", .metal3)]
print("card: \(device.name), \(families.filter { device.supportsFamily($0.1) }.map(\.0).joined(separator: " "))")
let card = try Card(device: device, library: device.makeLibrary(URL: file("try/engine.metallib")), programs: Data(contentsOf: file("engine/programs.json")))
card.leavesOut = leavesOut
nonisolated(unsafe) var mistakes = 0
let machine = try Machine(card: card, script: file(what == "page" ? "engine/display.js" : "try/try.js")) { line in if line.hasPrefix("error") { mistakes += 1; if mistakes > 40 { return } }; print(line) }
if each {
    card.together = 0
    card.each = { name, ms in if ms > 20 || name.hasPrefix("FAILED") { print(String(format: "   %7.1f ms  %@", ms, name)) } }
}
let programs = try String(contentsOf: file("engine/programs.json"), encoding: .utf8)

func save(_ name: String, quality: Double? = nil) throws {
    let (width, height, bytes) = card.picture(), row = width * 4
    var upright = [UInt8](repeating: 255, count: bytes.count)
    for y in 0..<height { upright.replaceSubrange((y * row)..<((y + 1) * row), with: bytes[((height - 1 - y) * row)..<((height - y) * row)]) }
    for i in stride(from: 3, to: upright.count, by: 4) { upright[i] = 255 }
    let picture = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: row, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: CGDataProvider(data: Data(upright) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    let end = quality == nil ? "png" : "jpg", type: UTType = quality == nil ? .png : .jpeg
    let to = CGImageDestinationCreateWithURL(out.appending(path: "\(name).\(end)") as CFURL, type.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(to, picture, quality.map { [kCGImageDestinationLossyCompressionQuality: $0] as CFDictionary })
    CGImageDestinationFinalize(to)
    if quality == nil { print("saved \(name).png") }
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
    // The card that GitHub's Macs with an Intel processor show their guests belongs to no family at all. It leaves out the smallest level of a
    // picture with halves, and a depth that is wiped and not drawn on. Every other one does both, and the sky needs neither.
    let isOdd = !families.contains { device.supportsFamily($0.1) }
    if wrong.isEmpty { print("all small things are as in a browser") } else { print("\(isOdd ? "known of this card" : "error: not as in a browser"):\n\(wrong)") }
    if !wrong.isEmpty, !isOdd || wrong.split(separator: "\n").count > 3 { exit(1) }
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
                while card.waiting > 1 { usleep(300) }
            }
        }
        card.settle()
        let all = Date().timeIntervalSince(from) * 1000 / Double(frames)
        script.sort(); swift.sort()
        print(String(format: "%@ %@: script %.1f ms in the middle (nine in ten %.1f, worst %.1f), Swift %.1f (%.1f, %.1f), card %.1f, from frame to frame %.1f, %d draws", shot, words[4], script[frames / 2], script[frames * 9 / 10], script.last!, swift[frames / 2], swift[frames * 9 / 10], swift.last!, (card.seconds - seconds) * 1000 / Double(frames), all, (card.draws - draws) / frames))
        try save("pace-\(shot)")
    }
case "film":
    try begin(words[4], size(words[5]))
    let name = words[6], frames = Int((words.count > 7 ? Double(words[7])! : 4) * 30)
    try FileManager.default.createDirectory(at: out.appending(path: name), withIntermediateDirectories: true)
    for i in 0..<frames {
        machine.queue.sync { machine.inside { $0.call("draw", [name, Double(i) / 30]) } }
        try save("\(name)/\(String(format: "%04d", i))", quality: 0.92)
    }
    print("\(frames) frames of \(name)")
case "page":
    let (width, height) = size(words[4]), seconds = words.count > 6 ? Double(words[6])! : 20, asked = words[5].split(separator: ":"), weather = asked[1].split(separator: ",").compactMap { Double($0) }
    nonisolated(unsafe) var heard = "", isShown = false, isOver = false
    let hear: (String) -> Void = { word in
        heard = word
        if word.contains("\"shown\"") { isShown = true }
        if word.contains("\"gone\"") { isOver = true }
        print("   says \(word.prefix(260))")
    }
    let order = ##"{"do":"begin","world":{"hour":\##(asked[2]),"place":{"lat":52.37,"lon":4.9},"weather":{"code":\##(Int(weather[0])),"cloud":\##(weather[1]),"wind":{"speed":\##(weather[2]),"from":250},"unit":"C","temp":14,"sky":{}},"view":"\##(asked[0])"},"panes":[{"x":\##(width * 3 / 4),"y":\##(height / 2),"width":\##(width / 6),"height":\##(height / 3),"radius":\##(width / 50),"opacity":1}],"forced":false}"##
    let from = Date()
    try machine.queue.sync {
        let land = try Data(contentsOf: file("engine/land.bin"), options: .alwaysMapped), note = try String(contentsOf: file("engine/land.json"), encoding: .utf8)
        machine.inside { $0.call("open", card: true, [programs, $0.reads(land), note, $0.ear(hear), width, height, 1]) }
        machine.inside { $0.call("tell", [#"{"do":"run","on":true,"width":\#(width)}"#]) }
        machine.inside { $0.call("tell", [order]) }
    }
    var turns: [Double] = [], swift: [Double] = [], since: Date?, seconds0 = 0.0, count = 0, leftOut = 0
    // An ordinary wait takes half as long again on a machine with little to do.
    let turning = DispatchSemaphore(value: 0), clock = DispatchSource.makeTimerSource(flags: .strict, queue: DispatchQueue(label: "turns", qos: .userInteractive))
    clock.schedule(deadline: .now(), repeating: 1 / 30, leeway: .microseconds(200))
    clock.setEventHandler { turning.signal() }
    clock.resume()
    while !isOver, since == nil ? Date().timeIntervalSince(from) < 240 : Date().timeIntervalSince(since!) < seconds {
        turning.wait()
        machine.queue.sync {
            guard machine.waiting < 2 else { if since != nil { leftOut += 1 }; return }
            let before = machine.worked
            machine.inside { $0.turn() }
            if since != nil { turns.append(machine.worked.script - before.script); swift.append(machine.worked.card - before.card) }
        }
        if isShown, since == nil { since = Date(); seconds0 = card.seconds; count = card.draws; print(String(format: "shown after %.1f s, %d pipelines in %.1f s", Date().timeIntervalSince(from), card.ready.count, card.ready.seconds)) }
    }
    if let since, !turns.isEmpty {
        let passed = Date().timeIntervalSince(since), n = turns.count
        turns.sort(); swift.sort()
        print(String(format: "page: %.1f turns a second, %d left out, script %.1f ms in the middle (mean %.1f, nine in ten %.1f, worst %.1f), Swift %.1f (%.1f, %.1f), card %.1f ms a turn, %d draws", Double(n) / passed, leftOut, turns[n / 2], turns.reduce(0, +) / Double(n), turns[n * 9 / 10], turns[n - 1], swift[n / 2], swift[n * 9 / 10], swift[n - 1], (card.seconds - seconds0) * 1000 / Double(n), (card.draws - count) / n))
    } else { print("error: nothing was shown, and the last word was \(heard)"); mistakes += 1 }
    machine.queue.sync { card.settle() }
    try save("page-\(asked[0])-\(Int(weather[0]))-\(asked[2])")
default: print("What is \(what)?"); exit(2)
}
print("mistakes: \(mistakes)")
exit(mistakes > 0 ? 1 : 0)
