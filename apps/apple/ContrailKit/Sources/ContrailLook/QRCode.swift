import CoreImage.CIFilterBuiltins
import SwiftUI

/// The dark modules of a QR code, without the quiet around them.
struct QRMatrix: Equatable, Sendable {
    let size: Int
    private let dark: [Bool]

    subscript(x: Int, y: Int) -> Bool { x >= 0 && y >= 0 && x < size && y < size && dark[y * size + x] }

    init?(_ text: String) {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        // The level that the receiver for Linux uses: a reflection on the glass is forgiven, and the modules stay large.
        filter.correctionLevel = "M"
        guard let image = filter.outputImage else { return nil }
        let width = Int(image.extent.width), height = Int(image.extent.height)
        var pixels = [UInt8](repeating: 255, count: width * height)
        CIContext(options: [.useSoftwareRenderer: true, .workingColorSpace: NSNull()]).render(
            image, toBitmap: &pixels, rowBytes: width, bounds: image.extent, format: .R8, colorSpace: nil
        )
        // Core Image leaves a rim of light around it.
        let filled = pixels.indices.filter { pixels[$0] < 128 }
        guard let left = filled.map({ $0 % width }).min(), let right = filled.map({ $0 % width }).max(), let top = filled.first.map({ $0 / width }) else { return nil }
        size = right - left + 1
        guard size >= 21, top + size <= height else { return nil }
        let side = size
        dark = (0..<side * side).map { pixels[(top + $0 / side) * width + left + $0 % side] < 128 }
    }
}

/// A QR code drawn as trails: every run of dark modules along a row is one short trail with rounded ends, and the three
/// finders are round-cornered windows. It is ours at a glance, and reads as far as squares do, because a reader looks at
/// the middle of each module.
struct QRTrails: Shape {
    let matrix: QRMatrix
    /// How much of a module's height a trail fills, and where it starts. The gap between two rows is whole pixels.
    let bar, top: CGFloat

    private static let finder = 7

    init(_ matrix: QRMatrix, pixels: Int) {
        self.matrix = matrix
        if pixels >= 6 {
            let gap = Int((Double(pixels) * 0.1).rounded())
            bar = CGFloat(pixels - gap) / CGFloat(pixels)
            top = CGFloat(gap / 2) / CGFloat(pixels)
        } else {
            bar = 0.9
            top = 0.05
        }
    }

    func path(in rect: CGRect) -> Path {
        let m = rect.width / CGFloat(matrix.size), side = matrix.size, last = side - Self.finder, end = min(0.36, bar / 2)
        func isInFinder(_ x: Int, _ y: Int) -> Bool { x < Self.finder && y < Self.finder || x >= last && y < Self.finder || x < Self.finder && y >= last }
        var path = Path()
        for y in 0..<side {
            var x = 0
            while x < side {
                guard matrix[x, y], !isInFinder(x, y) else {
                    x += 1
                    continue
                }
                var to = x + 1
                while matrix[to, y], !isInFinder(to, y) { to += 1 }
                let box = CGRect(x: rect.minX + CGFloat(x) * m, y: rect.minY + (CGFloat(y) + top) * m, width: CGFloat(to - x) * m, height: bar * m)
                path.addRoundedRect(in: box, cornerSize: CGSize(width: end * m, height: end * m))
                x = to
            }
        }
        // A finder is found by its proportions, 1:1:3:1:1 across the middle. A window keeps them: only its corners give way.
        for (x, y) in [(0, 0), (last, 0), (0, last)] {
            let middle = CGPoint(x: rect.minX + (CGFloat(x) + 3.5) * m, y: rect.minY + (CGFloat(y) + 3.5) * m)
            path.addPath(Self.pane(middle, 3.5 * m, 4.6))
            path.addPath(Self.pane(middle, 2.5 * m, 4))
            path.addPath(Self.pane(middle, 1.5 * m, 3.2))
        }
        return path
    }

    /// A superellipse: no seam where the straight side turns into the corner.
    private static func pane(_ middle: CGPoint, _ half: CGFloat, _ power: CGFloat) -> Path {
        Path { path in
            path.addLines((0..<72).map { i in
                let t = CGFloat(i) / 72 * .pi * 2, c = cos(t), s = sin(t)
                func out(_ v: CGFloat) -> CGFloat { half * (v < 0 ? -1 : 1) * pow(abs(v), 2 / power) }
                return CGPoint(x: middle.x + out(c), y: middle.y + out(s))
            })
            path.closeSubpath()
        }
    }
}
