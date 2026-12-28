#if DEBUG
import CoreVideo
import Foundation
import QuartzCore

/// A picture that moves and a tone, where no screen can be captured: in a simulator, and on a computer that nobody sits at.
@MainActor
public final class TestPicture {
    private var painter: Timer?
    public init() {}

    public func start(into feed: MirrorFeed, width: Int = 1280, height: Int = 720) {
        stop()
        // Only the timer has it.
        nonisolated(unsafe) var tick = 0
        painter = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in
            var made: CVPixelBuffer?
            CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &made)
            guard let buffer = made else { return }
            CVPixelBufferLockBaseAddress(buffer, [])
            let context = CGContext(
                data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            )
            for column in 0..<8 {
                context?.setFillColor(CGColor(red: column & 4 == 0 ? 0.1 : 0.9, green: column & 2 == 0 ? 0.2 : 0.8, blue: column & 1 == 0 ? 0.3 : 0.9, alpha: 1))
                context?.fill([CGRect(x: column * width / 8, y: 0, width: width / 8, height: height)])
            }
            context?.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            context?.fillEllipse(in: CGRect(x: tick * 6 % width - 60, y: height / 2 - 60, width: 120, height: 120))
            CVPixelBufferUnlockBaseAddress(buffer, [])
            tick += 1
            feed.put(buffer)
            if tick % 3 == 0 { feed.sound?.hum(from: tick / 3) }
        }
    }

    public func stop() {
        painter?.invalidate()
        painter = nil
    }
}
#endif
