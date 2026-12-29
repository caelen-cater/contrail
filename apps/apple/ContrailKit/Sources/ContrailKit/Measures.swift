#if DEBUG
import Foundation
#if canImport(Glibc)
import Glibc
#endif

/// The time, drawn into a picture as black and white blocks, so that whoever sees the picture knows how old it is. It is the
/// code of e2e/pages/pattern.html, and e2e/src/frames.ts reads it too: 24 bits of milliseconds and 8 to check them.
public enum TimeCode {
    /// Where a block is, in parts of the picture's width and height, from the top left.
    public static func block(_ i: Int) -> CGRect {
        CGRect(x: Double(80 + i % 16 * 70) / 1_280, y: Double(80 + i / 16 * 90) / 720, width: 70.0 / 1_280, height: 90.0 / 720)
    }

    public static var now: Int { Int(Date().timeIntervalSince1970 * 1_000) & 0xFF_FFFF }

    public static func blocks(_ time: Int) -> [Bool] {
        var check = 0
        for bit in 0..<24 { check ^= (time >> bit & 1) << (bit % 8) }
        return (0..<32).map { $0 < 24 ? time >> $0 & 1 == 1 : check >> ($0 - 24) & 1 == 1 }
    }

    /// Nothing when the picture is black, has no code or is too damaged.
    public static func read(_ isLight: (_ x: Double, _ y: Double) -> Bool) -> Int? {
        let seen = (0..<32).map { isLight(block($0).midX, block($0).midY) }
        guard seen.contains(true) else { return nil }
        let time = seen.prefix(24).enumerated().reduce(0) { $0 | ($1.element ? 1 << $1.offset : 0) }
        return blocks(time) == seen ? time : nil
    }

    /// How long ago that was, in milliseconds.
    public static func age(_ time: Int) -> Int { (now - time) & 0xFF_FFFF }
}

/// How long pictures were on their way, over the last few hundred of them.
public struct Ages: Sendable {
    private var ages: [Int] = [], times: [Double] = []
    public init() {}

    public mutating func add(_ age: Int, at time: Double) {
        ages.append(age)
        times.append(time)
        if ages.count > 300 {
            ages.removeFirst()
            times.removeFirst()
        }
    }

    public var counts: [String: Double] {
        guard ages.count > 20, let first = times.first, let last = times.last, last > first else { return [:] }
        let sorted = ages.sorted()
        return [
            "age of the pictures, median ms": Double(sorted[sorted.count / 2]), "age of the pictures, 95 % ms": Double(sorted[sorted.count * 95 / 100]),
            "pictures a second": (Double(ages.count - 1) / (last - first) * 10).rounded() / 10,
        ]
    }
}

/// The memory that the system holds against this program, in megabytes, and the most that it ever was: on Apple's systems the
/// number that ends an extension.
public var memoryInUse: (now: Double, most: Double) {
    #if canImport(Darwin)
    var info = task_vm_info_data_t(), count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let status = withUnsafeMutablePointer(to: &info) { info in
        info.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    return status == KERN_SUCCESS ? (Double(info.phys_footprint) / 1_048_576, Double(info.ledger_phys_footprint_peak) / 1_048_576) : (0, 0)
    #else
    let status = (try? String(contentsOfFile: "/proc/self/status", encoding: .utf8)) ?? ""
    let line = status.split(separator: "\n").first { $0.hasPrefix("RssAnon:") }?.split(whereSeparator: \.isWhitespace)
    let now = (line.flatMap { $0.count > 1 ? Double($0[1]) : nil } ?? 0) / 1_024
    return (now, now)
    #endif
}
#endif
