import Accelerate
import Metal

/// Room for the blocks of uniforms. Each command buffer writes behind the last, and gets its room back when the card has read it.
final class Memory: @unchecked Sendable {
    private let device: MTLDevice, size = 1 << 20, lock = NSLock()
    private var free: [MTLBuffer] = [], used: [MTLBuffer] = [], at = 0
    init(_ device: MTLDevice) { self.device = device }

    func begin() { at = size }

    func put(_ bytes: [UInt8]) -> (MTLBuffer, Int) {
        if at + bytes.count > size {
            let next = lock.withLock { free.popLast() } ?? device.makeBuffer(length: size, options: [.storageModeShared, .cpuCacheModeWriteCombined])!
            used.append(next)
            at = 0
        }
        let here = at, to = used.last!
        bytes.withUnsafeBytes { (to.contents() + here).copyMemory(from: $0.baseAddress!, byteCount: $0.count) }
        at = (here + bytes.count + 255) & ~255
        return (to, here)
    }

    private var ended: [[MTLBuffer]] = []
    /// The command buffer that has just been told all is on its way.
    func end() { lock.withLock { ended.append(used) }; used = [] }
    /// The card is done with the oldest of them.
    func giveBack() { lock.withLock { if !ended.isEmpty { free += ended.removeFirst() } } }
}

/// How far the card is. Asked by the thread that draws, told by Metal's.
final class Done: @unchecked Sendable {
    private let lock = NSCondition()
    private var fences: [Int32: Int] = [:], number = 0, finished = 0, timed: [Int32: (sum: Double, open: Int, last: Bool)] = [:]

    func begins(_ buffer: MTLCommandBuffer, query: Int32, memory: Memory, refused: @escaping @Sendable (String) -> Void) {
        lock.lock()
        number += 1
        if query != 0 { timed[query, default: (0, 0, false)].open += 1 }
        lock.unlock()
        buffer.addCompletedHandler { [self] buffer in
            memory.giveBack()
            if let error = buffer.error { refused("\(error)") }
            lock.lock()
            finished += 1
            worked += buffer.gpuEndTime - buffer.gpuStartTime
            if query != 0, var one = timed[query] { one.sum += buffer.gpuEndTime - buffer.gpuStartTime; one.open -= 1; timed[query] = one }
            lock.broadcast()
            lock.unlock()
        }
    }

    /// The fence stands at the end of the command buffer that is being written.
    func expect(_ fence: Int32, at _: MTLCommandBuffer) { lock.lock(); fences[fence] = number; lock.unlock() }
    func has(_ fence: Int32) -> Bool { lock.lock(); defer { lock.unlock() }; return finished >= fences[fence] ?? 0 }
    func last(_ query: Int32) { lock.lock(); timed[query, default: (0, 0, false)].last = true; lock.unlock() }
    func time(of query: Int32) -> Double { lock.lock(); defer { lock.unlock() }; guard let one = timed[query], one.last, one.open == 0 else { return -1 }; return one.sum * 1e9 }
    func forget(_ id: Int32) { lock.lock(); fences[id] = nil; timed[id] = nil; lock.unlock() }
    /// A picture is finished with this command buffer.
    func shows(_ buffer: MTLCommandBuffer) {
        lock.lock(); shown += 1; lock.unlock()
        buffer.addCompletedHandler { [self] _ in lock.lock(); shown -= 1; lock.unlock() }
    }
    /// How many pictures the card has been told and not finished yet.
    var pictures: Int { lock.lock(); defer { lock.unlock() }; return shown }
    private var shown = 0
    /// Until the card is done with this one of all command buffers, counted from 1.
    func wait(until which: Int) { lock.lock(); while finished < which { lock.wait() }; lock.unlock() }
    /// Until no more than so many command buffers are on their way.
    func wait(for most: Int) { lock.lock(); while number - finished > most { lock.wait() }; lock.unlock() }
    func waitForAll() { lock.lock(); while finished < number { lock.wait() }; lock.unlock() }
    /// Seconds that the card has worked in all.
    private var worked = 0.0
    var seconds: Double { lock.lock(); defer { lock.unlock() }; return worked }
}

enum Halves {
    static func from(_ floats: UnsafePointer<Float>, into halves: UnsafeMutablePointer<UInt16>, count: Int) {
        var source = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: floats), height: 1, width: vImagePixelCount(count), rowBytes: count * 4)
        var to = vImage_Buffer(data: halves, height: 1, width: vImagePixelCount(count), rowBytes: count * 2)
        vImageConvert_PlanarFtoPlanar16F(&source, &to, vImage_Flags(kvImageNoFlags))
    }
}
