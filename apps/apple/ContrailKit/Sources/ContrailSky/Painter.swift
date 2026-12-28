#if canImport(MetalKit)
import CoreGraphics
import ImageIO
import Metal

/// A pane of frosted glass that the face asks for: the sky as through frosted glass, inside a rounded rectangle.
public struct SkyPane: Equatable, Sendable {
    /// In points from the top left of the display.
    public var frame: CGRect
    public var radius: CGFloat
    /// How solid the glass is, 0 to 1.
    public var opacity: Double
    public init(frame: CGRect, radius: CGFloat, opacity: Double) {
        self.frame = frame
        self.radius = radius
        self.opacity = opacity
    }
}

/// The graphics card's side of the sky. A sky is slow to paint, so it is painted a few rows at a time into a picture that
/// is not shown, and the display fades from each finished one to the next. When its last row is done, a small blurred
/// copy is made for frosted glass and a tiny one is read back, for what the face has to know.
final class Painter: @unchecked Sendable {
    static let tiny = (width: 32, height: 18)
    private static let soft = (width: 160, height: 90)
    /// The blur looks this many times its own width to each side, in 6 steps.
    private static let reach = 2.2

    let device: any MTLDevice
    let queue: any MTLCommandQueue
    let shapes: Shapes
    private let states: [String: any MTLRenderPipelineState]
    private let noise, shape, moon: any MTLTexture
    private var fall: (kind: Falling.Kind, picture: any MTLTexture)?
    private var skies: [(any MTLTexture)?] = [nil, nil, nil]
    private let blurred: [any MTLTexture]
    private let small, side, least: any MTLTexture

    enum Problem: Error { case noMetal(String) }

    /// Takes a moment: the shaders are made ready and the shapes of the clouds are worked out.
    init(_ device: any MTLDevice, display: MTLPixelFormat) throws {
        guard let queue = device.makeCommandQueue() else { throw Problem.noMetal("queue") }
        self.device = device
        self.queue = queue
        shapes = Shapes()
        let library = try device.makeDefaultLibrary(bundle: .module)
        var states: [String: any MTLRenderPipelineState] = [:]
        for (name, format, blends) in [
            ("sky", MTLPixelFormat.rgba8Unorm, false), ("smaller", .rgba8Unorm, false), ("blur", .rgba8Unorm, false), ("show", display, false),
            ("wet", display, false), ("trail", display, true), ("dot", display, true), ("pane", display, true),
        ] {
            let wanted = MTLRenderPipelineDescriptor()
            wanted.label = name
            wanted.vertexFunction = library.makeFunction(name: "\(name)_vertex")
            wanted.fragmentFunction = library.makeFunction(name: "\(name)_fragment")
            let colour = wanted.colorAttachments[0]!
            colour.pixelFormat = format
            colour.isBlendingEnabled = blends
            // Every ink is already multiplied by how solid it is.
            colour.sourceRGBBlendFactor = .one
            colour.sourceAlphaBlendFactor = .one
            colour.destinationRGBBlendFactor = .oneMinusSourceAlpha
            colour.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            states[name] = try device.makeRenderPipelineState(descriptor: wanted)
        }
        self.states = states
        noise = try Self.picture(device, Noise.grain(), Noise.side, Noise.side)
        shape = try Self.picture(device, shapes.picture, Shapes.width, Shapes.height)
        moon = try Self.moon(device)
        blurred = try (0..<3).map { _ in try Self.sheet(device, Self.soft.width, Self.soft.height) }
        small = try Self.sheet(device, Self.soft.width, Self.soft.height)
        side = try Self.sheet(device, Self.soft.width, Self.soft.height)
        least = try Self.sheet(device, Self.tiny.width, Self.tiny.height)
    }

    private static func picture(_ device: any MTLDevice, _ pixels: [UInt8], _ width: Int, _ height: Int, _ format: MTLPixelFormat = .rgba8Unorm) throws -> any MTLTexture {
        let wanted = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
        wanted.usage = .shaderRead
        guard let picture = device.makeTexture(descriptor: wanted) else { throw Problem.noMetal("picture") }
        let row = pixels.count / height
        pixels.withUnsafeBytes {
            picture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: row)
        }
        return picture
    }

    /// A picture that can be painted into.
    private static func sheet(_ device: any MTLDevice, _ width: Int, _ height: Int) throws -> any MTLTexture {
        let wanted = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: width, height: height, mipmapped: false)
        wanted.usage = [.renderTarget, .shaderRead]
        wanted.storageMode = .private
        guard let sheet = device.makeTexture(descriptor: wanted) else { throw Problem.noMetal("sheet") }
        return sheet
    }

    /// NASA's map of the near side (Lunar Reconnaissance Orbiter, public domain).
    private static func moon(_ device: any MTLDevice) throws -> any MTLTexture {
        guard let file = Bundle.module.url(forResource: "moon", withExtension: "jpg"), let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil), let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { throw Problem.noMetal("moon") }
        var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
        pixels.withUnsafeMutableBytes {
            CGContext(
                data: $0.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )?.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        }
        return try picture(device, pixels, image.width, image.height)
    }

    // MARK: A sky

    /// Makes room for a sky of this size.
    func begin(_ slot: Int, width: Int, height: Int) {
        if skies[slot]?.width != width || skies[slot]?.height != height { skies[slot] = try? Self.sheet(device, width, height) }
    }

    /// Paints rows of a sky, counted from its foot.
    func paint(_ slot: Int, _ rows: Range<Int>, _ numbers: [SIMD4<Float>], _ commands: any MTLCommandBuffer) {
        guard let sky = skies[slot], let pass = encoder(commands, sky, keeps: rows.lowerBound > 0) else { return }
        pass.setScissorRect(MTLScissorRect(x: 0, y: rows.lowerBound, width: sky.width, height: rows.count))
        whole(pass, "sky", numbers, [noise, moon, shape])
        pass.endEncoding()
    }

    /// Makes the copies of a finished sky. The tiny one goes into the buffer that is given back.
    func finish(_ slot: Int, spread: Double, _ commands: any MTLCommandBuffer) -> (any MTLBuffer)? {
        guard let sky = skies[slot] else { return nil }
        func one(_ x: Double, _ y: Double) -> SIMD4<Float> { SIMD4(Float(x), Float(y), 0, 0) }
        func copy(_ from: any MTLTexture, _ to: any MTLTexture, _ name: String, _ numbers: [SIMD4<Float>]) {
            guard let pass = encoder(commands, to, keeps: false) else { return }
            whole(pass, name, numbers, [from])
            pass.endEncoding()
        }
        copy(sky, small, "smaller", [one(1 / Double(small.width) / 6, 1 / Double(small.height) / 6)])
        copy(small, least, "smaller", [one(1 / Double(least.width) / 6, 1 / Double(least.height) / 6)])
        let step = spread / Self.reach
        copy(small, side, "blur", [one(step / Double(side.width), 0), one(Self.reach, 0)])
        copy(side, blurred[slot], "blur", [one(0, step / Double(side.height)), one(Self.reach, 0)])
        let row = least.width * 4
        guard let buffer = device.makeBuffer(length: row * least.height, options: .storageModeShared), let blit = commands.makeBlitCommandEncoder() else { return nil }
        blit.copy(
            from: least, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(), sourceSize: MTLSize(width: least.width, height: least.height, depth: 1),
            to: buffer, destinationOffset: 0, destinationBytesPerRow: row, destinationBytesPerImage: buffer.length
        )
        blit.endEncoding()
        return buffer
    }

    /// How far the glass blurs, in pixels of a sky's blurred copy, on a display of this shape.
    static func spread(width: Double, height: Double) -> Double { 0.034 * min(width, height) / height * Double(soft.height) }

    // MARK: The display

    /// Draws a frame: two skies mixed, what falls, the flights, and the glass, whose rectangles are in pixels.
    func show(
        _ pass: any MTLRenderCommandEncoder, old: Int, fresh: Int, numbers: [String: [SIMD4<Float>]], falls: Falling.Kind?, flights: [(Ribbons, [String: [SIMD4<Float>]])],
        panes: [(frame: CGRect, radius: Double, opacity: Double)]
    ) {
        guard let was = skies[old], let now = skies[fresh] else { return }
        if let falls, let tile = tile(falls) {
            whole(pass, "wet", Moment.packed(ShaderNumbers.wet, numbers), [was, now, tile])
        } else {
            whole(pass, "show", Moment.packed(ShaderNumbers.show, numbers), [was, now])
        }
        for (flight, own) in flights {
            if !flight.runs.isEmpty, let corners = buffer(flight.corners) {
                pass.setRenderPipelineState(states["trail"]!)
                pass.setVertexBuffer(corners, offset: 0, index: 1)
                pass.setFragmentTexture(noise, index: 0)
                pass.setFragmentTexture(now, index: 1)
                for run in flight.runs {
                    var given = own
                    given["uTrail"]![0].y = Float(run.mark)
                    set(pass, Moment.packed(ShaderNumbers.trail, given))
                    pass.drawPrimitives(type: .triangleStrip, vertexStart: run.first, vertexCount: run.count)
                }
            }
            if !flight.dots.isEmpty, let corners = buffer(flight.dots) {
                pass.setRenderPipelineState(states["dot"]!)
                pass.setVertexBuffer(corners, offset: 0, index: 1)
                pass.setFragmentTexture(now, index: 0)
                set(pass, Moment.packed(ShaderNumbers.dot, own))
                pass.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: flight.dots.count / Ribbons.dotFloats)
            }
        }
        for pane in panes {
            var given = numbers, square: [SIMD2<Float>] = [SIMD2(0, 0), SIMD2(1, 0), SIMD2(0, 1), SIMD2(1, 1)]
            given["uPane"] = [SIMD4(Float(pane.frame.minX), Float(pane.frame.minY), Float(pane.frame.width), Float(pane.frame.height))]
            given["uRound"] = [SIMD4(Float(pane.radius), Float(pane.opacity), 0, 0)]
            pass.setRenderPipelineState(states["pane"]!)
            pass.setVertexBytes(&square, length: MemoryLayout<SIMD2<Float>>.stride * 4, index: 1)
            pass.setFragmentTexture(blurred[old], index: 0)
            pass.setFragmentTexture(blurred[fresh], index: 1)
            set(pass, Moment.packed(ShaderNumbers.pane, given))
            pass.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        }
    }

    private func tile(_ kind: Falling.Kind) -> (any MTLTexture)? {
        if let fall, fall.kind == kind { return fall.picture }
        let tile = Falling.tile(kind)
        guard let picture = try? Self.picture(device, tile.pixels, tile.width, tile.height, .r8Unorm) else { return nil }
        fall = (kind, picture)
        return picture
    }

    private func buffer(_ numbers: [Float]) -> (any MTLBuffer)? {
        numbers.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared) }
    }

    private func encoder(_ commands: any MTLCommandBuffer, _ target: any MTLTexture, keeps: Bool) -> (any MTLRenderCommandEncoder)? {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = keeps ? .load : .dontCare
        pass.colorAttachments[0].storeAction = .store
        return commands.makeRenderCommandEncoder(descriptor: pass)
    }

    private func set(_ pass: any MTLRenderCommandEncoder, _ numbers: [SIMD4<Float>]) {
        numbers.withUnsafeBytes {
            pass.setVertexBytes($0.baseAddress!, length: $0.count, index: 0)
            pass.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0)
        }
    }

    private func whole(_ pass: any MTLRenderCommandEncoder, _ name: String, _ numbers: [SIMD4<Float>], _ pictures: [any MTLTexture]) {
        pass.setRenderPipelineState(states[name]!)
        set(pass, numbers)
        for (i, picture) in pictures.enumerated() { pass.setFragmentTexture(picture, index: i) }
        pass.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    }
}
#endif
