import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
import ImageIO
#endif

/// A finished sky that is ready to be shown.
public struct SkyPicture: Sendable {
    #if canImport(CoreGraphics)
    /// It is larger than the display by `margin` on every side.
    public let image: CGImage
    /// The same, tiny and blurred, for glass in front of it.
    public let blurred: CGImage
    #endif
    public let look: SkyLook
    /// What it is made of. Two pictures of the same sort show the same clouds, only a little later.
    let sort: String, key: String

    /// How far a picture can be moved without an edge coming in, in points.
    public static let margin = 8.0
}

/// Mixes the sky of an hour from the finished pictures that come with the app (scripts/sky.sh): those of the receiver for Linux,
/// or the quiet ones of the page that sends. It happens a few times an hour, and nothing runs in between.
struct Pictures: SkyPainter {
    let folder: URL, stills: SkyStills

    /// - Parameter folder: `sky`, among the resources of the app.
    init(_ pack: SkyStage.Pack, in folder: URL) throws {
        switch pack {
        case .display:
            self.folder = folder.appendingPathComponent("stills")
            stills = try SkyStills(list: Data(contentsOf: self.folder.appendingPathComponent("list.js")))
        case .quiet:
            self.folder = folder.appendingPathComponent("quiet")
            stills = .quiet
        }
    }

    func paint(_ moment: SkyMoment, width: Double, height: Double, scale: Double, last: SkyPicture?) async -> SkyPicture? {
        let mixture = stills.mixture(moment, isTall: height > width)
        let key = "\(mixture.map { "\($0.still.file) \(Int(($0.share * 60).rounded()))" }) \(width) \(height) \(scale)"
        if last?.key == key { return nil }
        #if canImport(CoreGraphics)
        let files = mixture.map { (folder.appendingPathComponent($0.still.file), $0.share) }, sort = "\(moment.isAbove) \(moment.kind) \(width) \(height)"
        return await Task.detached(priority: .userInitiated) {
            Self.mix(files, width: width, height: height, scale: scale).map {
                SkyPicture(image: $0.whole, blurred: $0.blurred, look: SkyLook(pixels: $0.tiny.pixels, width: $0.tiny.width, height: $0.tiny.height, sunHeight: moment.sun.height), sort: sort, key: key)
            }
        }.value
        #else
        return nil
        #endif
    }
}

#if canImport(CoreGraphics)
extension Pictures {
    /// No picture has more pixels than this along its longer side.
    private static let largest = 2_400.0

    private struct Made { let whole, blurred: CGImage, tiny: (pixels: [UInt8], width: Int, height: Int) }

    private static func mix(_ files: [(URL, Double)], width: Double, height: Double, scale: Double) -> Made? {
        // To be exact, the sky is mixed for the display with its margin around it, so that a picture of the display's shape hardly loses anything.
        let across = width + 2 * SkyPicture.margin, down = height + 2 * SkyPicture.margin, by = min(scale, largest / max(across, down))
        guard let canvas = canvas(Int((across * by).rounded()), Int((down * by).rounded())) else { return nil }
        canvas.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
        canvas.fill(CGRect(x: 0, y: 0, width: canvas.width, height: canvas.height))
        canvas.setBlendMode(.plusLighter)
        canvas.interpolationQuality = .high
        for (file, share) in files {
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
            let at = Crop(width: Double(canvas.width), height: Double(canvas.height), pictureWidth: Double(image.width), pictureHeight: Double(image.height))
            canvas.setAlpha(share)
            // Core Graphics counts from the foot, where the foot of the picture is.
            canvas.draw(image, in: CGRect(x: at.left, y: 0, width: at.width, height: at.height))
        }
        guard let whole = canvas.makeImage() else { return nil }
        guard let small = shrunk(whole, to: 160), let blurred = blur(small), let tiny = shrunk(small, to: 64), let read = pixels(tiny) else { return nil }
        return Made(whole: whole, blurred: blurred, tiny: read)
    }

    private static func canvas(_ width: Int, _ height: Int) -> CGContext? {
        CGContext(
            data: nil, width: max(2, width), height: max(2, height), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        )
    }

    /// Halves a picture until it is about this wide or high. Each pixel of what is left has seen all of those it stands for.
    private static func shrunk(_ image: CGImage, to longest: Int) -> CGImage? {
        var now = image
        while max(now.width, now.height) >= longest * 2 {
            guard let half = canvas(now.width / 2, now.height / 2) else { return nil }
            half.interpolationQuality = .medium
            half.draw(now, in: CGRect(x: 0, y: 0, width: half.width, height: half.height))
            guard let next = half.makeImage() else { return nil }
            now = next
        }
        return now
    }

    /// Red, green, blue and one more, from the top left, without gaps between the rows.
    private static func pixels(_ image: CGImage) -> (pixels: [UInt8], width: Int, height: Int)? {
        let width = image.width, height = image.height
        var all = [UInt8](repeating: 0, count: width * height * 4)
        let isDrawn = all.withUnsafeMutableBytes { bytes in
            guard let canvas = CGContext(
                data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return false }
            canvas.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return isDrawn ? (all, width, height) : nil
    }

    private static func blur(_ image: CGImage) -> CGImage? {
        guard let (from, width, height) = pixels(image) else { return nil }
        let blurred = Glazing.blur(from, width: width, height: height)
        guard let data = CGDataProvider(data: Data(blurred) as CFData) else { return nil }
        return CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue), provider: data, decode: nil, shouldInterpolate: true, intent: .defaultIntent
        )
    }
}
#endif

/// What glass does to the sky behind it.
enum Glazing {
    /// How far it blurs, as a share of the shorter side.
    private static let far = 0.034

    /// A bell over the picture, along the lines and then along the columns. Four bytes a pixel, of which the last is made opaque.
    static func blur(_ pixels: [UInt8], width: Int, height: Int) -> [UInt8] {
        let far = Self.far * Double(min(width, height)), reach = Int((far * 2).rounded(.up))
        let bell = (-reach...reach).map { Float(exp(-Double($0 * $0) / (2 * far * far))) }, all = bell.reduce(0, +)
        var now = (0..<width * height).map { SIMD4<Float>(Float(pixels[$0 * 4]), Float(pixels[$0 * 4 + 1]), Float(pixels[$0 * 4 + 2]), 0) }
        for (step, line, long, count) in [(1, width, width, height), (width, 1, height, width)] {
            let from = now
            for row in 0..<count {
                for i in 0..<long {
                    var sum = SIMD4<Float>()
                    for j in -reach...reach { sum += from[row * line + min(long - 1, max(0, i + j)) * step] * bell[j + reach] }
                    now[row * line + i * step] = sum / all
                }
            }
        }
        return now.flatMap { [UInt8($0.x.rounded()), UInt8($0.y.rounded()), UInt8($0.z.rounded()), 255] }
    }
}
