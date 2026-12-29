#if DEBUG
import ContrailKit
import CoreVideo
import Foundation
@preconcurrency import LiveKitWebRTC
import QuartzCore

/// A picture that moves and a tone, where no screen can be captured: in a simulator, and on a computer that nobody sits at.
@MainActor
public final class TestPicture {
    private var painter: (any DispatchSourceTimer)?
    /// Its own thread, as the system's captures have one: a Mac app that nobody looks at runs its timers when it suits the system.
    private let queue = DispatchQueue(label: "sh.contrail.pattern", qos: .userInteractive)
    public init() {}

    public func start(into feed: MirrorFeed, width: Int = 1280, height: Int = 720) {
        stop()
        // Only the timer has it.
        nonisolated(unsafe) var tick = 0
        let painter = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        painter.schedule(deadline: .now(), repeating: .nanoseconds(33_333_333), leeway: .milliseconds(1))
        painter.setEventHandler { @Sendable in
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
            for (i, isLight) in TimeCode.blocks(TimeCode.now).enumerated() {
                let block = TimeCode.block(i), value: CGFloat = isLight ? 1 : 0
                context?.setFillColor(CGColor(red: value, green: value, blue: value, alpha: 1))
                // Here the foot of a picture is nought.
                context?.fill([CGRect(x: block.minX * Double(width), y: (1 - block.maxY) * Double(height), width: block.width * Double(width), height: block.height * Double(height))])
            }
            context?.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            context?.fillEllipse(in: CGRect(x: tick * 6 % width - 60, y: height / 2 - 60, width: 120, height: 120))
            CVPixelBufferUnlockBaseAddress(buffer, [])
            tick += 1
            feed.put(buffer)
            if tick % 3 == 0 { feed.sound?.hum(from: tick / 3) }
        }
        painter.resume()
        self.painter = painter
    }

    public func stop() {
        painter?.cancel()
        painter = nil
    }
}

/// Reads the time that `TestPicture` draws, as each picture comes out of the decoder. When both ends are on one machine, that
/// is how long it was on its way: encoded, sent, received in order and decoded.
final class PictureClock: NSObject, LKRTCVideoRenderer, @unchecked Sendable {
    private let lock = NSLock()
    private var ages = Ages()

    func setSize(_: CGSize) {}
    func renderFrame(_ frame: LKRTCVideoFrame?) {
        let now = CACurrentMediaTime()
        guard let picture = frame?.buffer.toI420() else { return }
        let width = Int(picture.width), height = Int(picture.height), stride = Int(picture.strideY), luma = picture.dataY
        guard let time = TimeCode.read({ x, y in luma[Int(y * Double(height)) * stride + Int(x * Double(width))] > 128 }) else { return }
        let age = TimeCode.age(time)
        lock.withLock { ages.add(age, at: now) }
    }

    var counts: [String: Double] { lock.withLock { ages.counts } }
}
#endif
