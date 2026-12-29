import Foundation
import JavaScriptCore
import Metal

/// JavaScriptCore with a clock, timers, turns of the screen, and a card to draw on. Everything of it happens on `queue`.
public final class Machine: @unchecked Sendable {
    public let card: Card
    public let queue: DispatchQueue
    /// What the script says, and what goes wrong.
    public var log: @Sendable (String) -> Void
    /// A picture is finished: what it is on, with its first row at the foot, and what may still be told to the card before it begins.
    public var shown: (MTLTexture, MTLCommandBuffer) -> Void = { _, _ in }
    /// Milliseconds that the script has worked, and the Swift side of the card in them.
    public private(set) var worked = (script: 0.0, card: 0.0)

    /// From when on the picture that was kept goes, and in how many seconds.
    private var fade = (from: Date.distantPast, seconds: 0.0)
    /// How much of the picture that was kept is still seen before the one that is there now.
    public var before: Double {
        guard card.kept != nil else { return 0 }
        let gone = fade.seconds > 0 ? Date().timeIntervalSince(fade.from) / fade.seconds : 1, left = gone <= 0 ? 1 : gone >= 1 ? 0 : 1 - gone * gone * (3 - 2 * gone)
        if left == 0 { card.kept = nil }
        return left
    }

    let context: JSContext
    private let began = DispatchTime.now().uptimeNanoseconds, list: UnsafeMutableRawPointer, room = 1 << 20
    private var host: JSValue?, stopped = false

    /// `script` is what tools/bundle.mjs has made. It leaves an object `Contrail` with `install`.
    public init(card: Card, script: URL, queue: DispatchQueue = DispatchQueue(label: "sh.contrail.sky", qos: .userInitiated), log: @escaping @Sendable (String) -> Void) throws {
        self.card = card
        self.queue = queue
        self.log = log
        list = UnsafeMutableRawPointer.allocate(byteCount: room, alignment: 16)
        guard let context = JSContext() else { throw Trouble("There is no JavaScript") }
        self.context = context
        card.log = log
        card.refused = { log("error: \($0), \($1)") }
        var wrong: String?
        context.exceptionHandler = { _, error in
            let words = "error: \(error?.toString() ?? "?") \(error?.objectForKeyedSubscript("stack")?.toString() ?? "")"
            wrong = words
            log(words)
        }
        let text = try String(contentsOf: script, encoding: .utf8)
        context.evaluateScript(text, withSourceURL: URL(string: script.lastPathComponent))
        if let wrong { throw Trouble(wrong) }
        host = context.objectForKeyedSubscript("Contrail")?.invokeMethod("install", withArguments: [native()])
        if let wrong { throw Trouble(wrong) }
    }

    deinit { list.deallocate() }

    private func native() -> JSValue {
        let own = JSValue(newObjectIn: context)!
        let now: @convention(block) () -> Double = { [began] in Double(DispatchTime.now().uptimeNanoseconds - began) / 1e6 }
        let later: @convention(block) (Double, Int) -> Void = { [weak self] ms, number in
            self?.queue.asyncAfter(deadline: .now() + ms / 1000) { self?.inside { $0.host?.invokeMethod("ring", withArguments: [number]) } }
        }
        let log = self.log
        let say: @convention(block) (String) -> Void = { log($0) }
        let fade: @convention(block) (Double, Double) -> Void = { [weak self] delay, ms in self?.fade = (Date(timeIntervalSinceNow: delay / 1000), ms / 1000) }
        let stored: @convention(block) (String) -> String? = { UserDefaults.standard.string(forKey: $0) }
        let store: @convention(block) (String, String) -> Void = { UserDefaults.standard.set($1, forKey: $0) }
        own.setObject(fade, forKeyedSubscript: "fade" as NSString)
        own.setObject(stored, forKeyedSubscript: "stored" as NSString)
        own.setObject(store, forKeyedSubscript: "store" as NSString)
        own.setObject(now, forKeyedSubscript: "now" as NSString)
        own.setObject(later, forKeyedSubscript: "later" as NSString)
        own.setObject(say, forKeyedSubscript: "log" as NSString)
        return own
    }

    /// The card, as js/context.js wants it.
    private func cardForScript() -> JSValue {
        let own = JSValue(newObjectIn: context)!, ref = context.jsGlobalContextRef!
        let buffer = JSObjectMakeArrayBufferWithBytesNoCopy(ref, list, room, { _, _ in }, nil, nil)
        own.setObject(JSValue(jsValueRef: buffer, in: context), forKeyedSubscript: "list" as NSString)
        own.setObject(card.device.name, forKeyedSubscript: "name" as NSString)
        own.setObject(["samples": 4, "side": card.side, "pixel": card.widest], forKeyedSubscript: "limits" as NSString)
        let run: @convention(block) (Int) -> Void = { [unowned self] count in
            let from = DispatchTime.now().uptimeNanoseconds
            card.run(list.assumingMemoryBound(to: Int32.self), count, shown: shown)
            worked.card += Double(DispatchTime.now().uptimeNanoseconds - from) / 1e6
        }
        let take: @convention(block) (JSValue) -> Int32 = { [unowned self] numbers in
            let (bytes, count) = Self.bytes(numbers)
            return bytes.map { card.take($0, count) } ?? 0
        }
        let find: @convention(block) (JSValue, JSValue, String) -> Int = { [unowned self] corners, points, what in
            var name = Fingerprint()
            for text in [corners, points] {
                let letters = JSValueToStringCopy(ref, text.jsValueRef, nil)!
                name.take(UnsafeBufferPointer(start: JSStringGetCharactersPtr(letters), count: JSStringGetLength(letters)))
                JSStringRelease(letters)
            }
            return card.find(name.name, for: what)
        }
        let passed: @convention(block) (Int32) -> Bool = { [unowned self] fence in card.passed(fence) }
        let took: @convention(block) (Int32) -> Double = { [unowned self] query in card.took(query) }
        let fetch: @convention(block) (Int32, Int, JSValue) -> Void = { [unowned self] id, from, into in
            let (bytes, count) = Self.bytes(into)
            if let bytes { card.fetch(id, from: from, into: bytes, count: count) }
        }
        own.setObject(run, forKeyedSubscript: "run" as NSString)
        own.setObject(take, forKeyedSubscript: "take" as NSString)
        own.setObject(find, forKeyedSubscript: "find" as NSString)
        own.setObject(passed, forKeyedSubscript: "passed" as NSString)
        own.setObject(took, forKeyedSubscript: "took" as NSString)
        own.setObject(fetch, forKeyedSubscript: "fetch" as NSString)
        return own
    }

    private static func bytes(_ value: JSValue) -> (UnsafeMutableRawPointer?, Int) {
        let ref = value.context.jsGlobalContextRef, object = value.jsValueRef
        guard JSValueGetTypedArrayType(ref, object, nil) != kJSTypedArrayTypeNone else { return (nil, 0) }
        return (JSObjectGetTypedArrayBytesPtr(ref, object, nil).map { $0 + JSObjectGetTypedArrayByteOffset(ref, object, nil) }, JSObjectGetTypedArrayByteLength(ref, object, nil))
    }

    /// A list of bytes that the script reads where it lies. Nobody may write into it.
    public func reads(_ data: Data) -> JSValue {
        let kept = Unmanaged.passRetained(data as NSData), ref = context.jsGlobalContextRef
        let buffer = JSObjectMakeArrayBufferWithBytesNoCopy(ref, UnsafeMutableRawPointer(mutating: kept.takeUnretainedValue().bytes), data.count, { _, held in Unmanaged<NSData>.fromOpaque(held!).release() }, kept.toOpaque(), nil)
        return JSValue(jsValueRef: buffer, in: context)
    }

    /// Something in Swift that the script can call with a text.
    public func ear(_ hear: @escaping (String) -> Void) -> JSValue {
        let own: @convention(block) (String) -> Void = hear
        return JSValue(object: own, in: context)
    }

    /// Runs something that has to do with the script. Only on `queue`.
    public func inside(_ work: (Machine) -> Void) {
        guard !stopped else { return }
        let from = DispatchTime.now().uptimeNanoseconds, before = worked.card
        work(self)
        worked.script += Double(DispatchTime.now().uptimeNanoseconds - from) / 1e6 - (worked.card - before)
    }

    /// Calls something that the script has left in `Contrail`. The card comes first when it is asked for.
    @discardableResult public func call(_ name: String, card wanted: Bool = false, _ words: [Any]) -> JSValue? {
        context.objectForKeyedSubscript("Contrail")?.invokeMethod(name, withArguments: (wanted ? [cardForScript()] : []) + words)
    }

    /// The screen turns. Gives back whether the script wants the next turn too.
    @discardableResult public func turn() -> Bool {
        host?.invokeMethod("turn", withArguments: [Double(DispatchTime.now().uptimeNanoseconds - began) / 1e6])?.toBool() ?? false
    }
    public var waiting: Int { card.waiting }

    public func stop() { stopped = true; card.settle() }
}
