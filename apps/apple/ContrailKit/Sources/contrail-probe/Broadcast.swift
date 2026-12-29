#if DEBUG && canImport(ContrailMedia)
import ContrailCore
import ContrailKit
import ContrailMedia
import CoreVideo
import Foundation

/// Pictures of a screen, in the size and the form in which an iPhone gives them to the extension that sends them.
@MainActor
final class PretendScreen {
    static let width = 1_206, height = 2_622
    let feed = MirrorFeed(hasSound: true)
    private var painter: Timer?

    /// - Parameters:
    ///   - sends: whether they go out, or are only made.
    ///   - hasSound: whether a tone goes with them.
    func start(sends: Bool, hasSound: Bool = true) {
        painter?.invalidate()
        var pool: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, [kCVPixelBufferPoolMinimumBufferCountKey: 3] as CFDictionary, [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, kCVPixelBufferWidthKey: Self.width,
            kCVPixelBufferHeightKey: Self.height, kCVPixelBufferIOSurfacePropertiesKey: [:],
        ] as CFDictionary, &pool)
        nonisolated(unsafe) var tick = 0
        nonisolated(unsafe) let made = pool
        painter = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [feed] _ in
            var fresh: CVPixelBuffer?
            guard let made, CVPixelBufferPoolCreatePixelBuffer(nil, made, &fresh) == kCVReturnSuccess, let buffer = fresh else { return }
            CVPixelBufferLockBaseAddress(buffer, [])
            for plane in 0..<2 {
                guard let base = CVPixelBufferGetBaseAddressOfPlane(buffer, plane) else { continue }
                let row = CVPixelBufferGetBytesPerRowOfPlane(buffer, plane)
                // Lines that move up, as a page does that somebody scrolls through.
                for y in 0..<CVPixelBufferGetHeightOfPlane(buffer, plane) {
                    memset(base + y * row, plane == 0 ? Int32((y / 12 + tick) % 5 == 0 ? 40 : 235) : 128, row)
                }
            }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            tick += 1
            guard sends else { return }
            feed.put(buffer)
            if hasSound, tick % 3 == 0 { feed.sound?.hum(from: tick / 3) }
        }
    }
}
#endif
