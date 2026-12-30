import Metal

/// Draws with Metal what js/context.js has written down.
///
/// A picture in memory lies as WebGL has it, its first row at the foot: every corner is turned upside down in the
/// translated shader, and then places in a picture, `gl_FragCoord` and what a shader looks up agree without another word.
/// Only what is shown is turned round, by whoever shows it (`shown`).
///
/// It belongs to one thread at a time.
public final class Card {
    public let device: MTLDevice
    let queue: MTLCommandQueue
    let library: MTLLibrary
    let programs: [Program]
    private let index: [String: Int]
    /// Hears of mistakes.
    var log: (String) -> Void = { _ in }
    /// So many passes go to the card at once. With 0 every single thing that is drawn goes alone, for a card so slow that a whole pass would be too much.
    public var together = 12
    /// Hears what each command buffer was for, and how many milliseconds the card had to do with it.
    public var each: (@Sendable (String, Double) -> Void)?
    private var names: [String] = []
    /// Programs that are not drawn with, for whoever looks for the one that is to blame.
    public var leavesOut: Set<String> = []
    /// It cannot go on, with one word for why and more of them. `lost`: the card has given something up that it was told to draw, and may
    /// refuse all that follows. `failed`: the sky wants a program that nobody has translated. Called on any thread.
    public var refused: @Sendable (String, String) -> Void = { _, _ in }

    // What there is, by the number that JavaScript gave it.
    private var images: [Int32: Image] = [:], numbers: [Int32: Numbers] = [:], frames: [Int32: Frame] = [:], lists: [Int32: List] = [:], running: [Int32: Running] = [:]
    private var taken: [Int32: (memory: MTLBuffer, bytes: Int)] = [:], nextTaken: Int32 = 1

    // The state.
    private var program: Running?, list: List
    private let plain = List()
    private var units = [[Image?]](repeating: [nil, nil, nil], count: 32)
    private var into: Frame, from: Frame
    let canvas = Frame(), screen = Image()
    private var viewport = MTLViewport(originX: 0, originY: 0, width: 1, height: 1, znear: 0, zfar: 1), scissor = MTLScissorRect(x: 0, y: 0, width: 1, height: 1)
    /// Blending, depth, culling, scissor, offset.
    private var able = [false, false, false, false, false]
    private var factors: [Int32] = [1, 0, 1, 0], equation: Int32 = 32774, colourMask: Int32 = 15, depthMask = true, depthFunc: Int32 = 513
    private var blendColour = (Float(0), Float(0), Float(0), Float(0)), clearColour = MTLClearColor(), clearDepth = 1.0, offset = (Float(0), Float(0))

    // The pass that is being drawn, and what it has been told already.
    private var buffer: MTLCommandBuffer?, pass: MTLRenderCommandEncoder?, passFrame: Frame?, blit: MTLBlitCommandEncoder?
    private var passShape = Shape(), passSize = (0, 0), passes = 0, drawn = false, count = 0, told = Told()
    private struct Told { var pipeline: ObjectIdentifier?, depth: Int = -1, images = [ObjectIdentifier?](repeating: nil, count: 64), samplers = [ObjectIdentifier?](repeating: nil, count: 64), viewport: MTLViewport?, scissor: MTLScissorRect?, offset: (Float, Float) = (0, 0), cull = false, blend: (Float, Float, Float, Float)? }

    // What is kept.
    struct Shape: Hashable { var colours = [MTLPixelFormat](repeating: .invalid, count: 8), depth = MTLPixelFormat.invalid, samples = 1 }
    private struct Way: Hashable { var program: Int, shape: Shape, list: [List.Attribute], blend: [Int32], mask: Int32 }
    private var pipelines: [Way: MTLRenderPipelineState] = [:], depths: [Int: MTLDepthStencilState] = [:], samplers: [[Int32]: MTLSamplerState] = [:], functions: [String: MTLFunction] = [:]
    private var memory: Memory
    private let blank: [Image]
    private lazy var one: MTLBuffer = { let values: [Float] = [0, 0, 0, 1]; return device.makeBuffer(bytes: values, length: 16)! }()
    private var owns: [Own: MTLRenderPipelineState] = [:]

    // How far the card is.
    private let done = Done()
    private var query: Int32 = 0
    /// How many programs have been made ready, and how long that took.
    public private(set) var ready = (count: 0, seconds: 0.0)
    public private(set) var draws = 0

    public init(device: MTLDevice, library: MTLLibrary, programs data: Data) throws {
        self.device = device
        self.library = library
        guard let queue = device.makeCommandQueue() else { throw Trouble("This card takes no commands") }
        self.queue = queue
        programs = try JSONDecoder().decode([Program].self, from: data)
        index = Dictionary(programs.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        memory = Memory(device)
        blank = try Self.makeBlanks(device, queue)
        list = plain
        into = canvas
        from = canvas
        screen.format = Names.format(32856)
        canvas.spots[0].image = screen
        resize(300, 150)
    }

    /// The most bytes that a pixel of all colours together may have.
    var widest: Int { device.supportsFamily(.apple4) || device.supportsFamily(.mac2) ? 64 : 32 }
    var side: Int { device.supportsFamily(.apple3) || device.supportsFamily(.mac2) ? 16384 : 8192 }

    // MARK: - Asked at once, and not through the list

    func find(_ name: String, for what: String) -> Int {
        if let at = index[name] { return at }
        refused("failed", "nobody has translated the program \(what.isEmpty ? name : what)")
        return -1
    }

    func take(_ bytes: UnsafeRawPointer, _ count: Int) -> Int32 {
        defer { nextTaken += 1 }
        taken[nextTaken] = (device.makeBuffer(bytes: bytes, length: max(count, 4), options: .storageModeShared)!, count)
        return nextTaken
    }

    func passed(_ fence: Int32) -> Bool { done.has(fence) }
    /// How long the card worked between the two ends of a question, in billionths of a second, or -1.
    func took(_ query: Int32) -> Double { done.time(of: query) }

    func fetch(_ id: Int32, from: Int, into: UnsafeMutableRawPointer, count: Int) {
        guard let own = numbers[id], let memory = own.memory else { return }
        if own.written == self.count, buffer != nil { commit() }
        done.wait(until: own.written)
        into.copyMemory(from: memory.contents() + from, byteCount: min(count, memory.length - from))
    }

    /// The picture on the canvas, its first row at the foot, four bytes for each pixel.
    public func picture() -> (width: Int, height: Int, bytes: [UInt8]) {
        let texture = screen.texture!, w = texture.width, h = texture.height
        let into = device.makeBuffer(length: w * h * 4, options: .storageModeShared)!
        let encoder = copying()
        encoder.copy(from: texture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(), sourceSize: MTLSize(width: w, height: h, depth: 1), to: into, destinationOffset: 0, destinationBytesPerRow: w * 4, destinationBytesPerImage: w * h * 4)
        commit()
        done.waitForAll()
        return (w, h, [UInt8](UnsafeRawBufferPointer(start: into.contents(), count: w * h * 4)))
    }

    /// Seconds that the card has worked until now.
    public var seconds: Double { done.seconds }
    /// How many pictures it has been told and has not finished yet.
    public var waiting: Int { done.pictures }

    /// Lets the card finish what it has been told, and waits for it.
    public func settle() { commit(); done.waitForAll() }

    // MARK: - The list

    /// Reads the list. `shown` is called where a picture is finished: with what it was drawn on, whose first row is the foot of the picture, and
    /// with what more may be told to the card before it begins.
    func run(_ words: UnsafePointer<Int32>, _ count: Int, shown: (MTLTexture, MTLCommandBuffer) -> Void) {
        var i = 0
        let floats = UnsafeRawPointer(words).assumingMemoryBound(to: Float.self)
        while i < count {
            guard let word = Word(rawValue: words[i]) else { return log("error: \(words[i]) is no word, at \(i) of \(count)") }
            let w = words + i + 1, f = floats + i + 1
            switch word {
            case .end: return
            case .use:
                if w[1] >= 0 { running[w[0]] = Running(programs[Int(w[1])]) }
                program = running[w[0]]
                i += 3
            case .block:
                let n = Int(w[0]) * 4
                program?.block.withUnsafeMutableBytes { bytes in if bytes.count == n { bytes.copyMemory(from: UnsafeRawBufferPointer(start: w + 1, count: n)) } }
                if program?.block.count != n { program?.block = [UInt8](UnsafeRawBufferPointer(start: w + 1, count: n)) }
                program?.place = nil
                i += 2 + Int(w[0])
            case .unit: units[Int(w[0])][Int(w[1])] = w[2] == 0 ? nil : image(w[2]); i += 4
            case .image: running[w[0]]?.units[Int(w[1])] = Int(w[2]); i += 4
            case .viewport: viewport = MTLViewport(originX: Double(w[0]), originY: Double(w[1]), width: Double(w[2]), height: Double(w[3]), znear: 0, zfar: 1); i += 5
            case .scissor: scissor = MTLScissorRect(x: max(0, Int(w[0])), y: max(0, Int(w[1])), width: max(0, Int(w[2]) + min(0, Int(w[0]))), height: max(0, Int(w[3]) + min(0, Int(w[1])))); i += 5
            case .able: able[Int(w[0])] = w[1] != 0; i += 3
            case .blend: factors = [w[0], w[1], w[2], w[3]]; i += 5
            case .equation: equation = w[0]; i += 2
            case .blendColour: blendColour = (f[0], f[1], f[2], f[3]); i += 5
            case .depthMask: depthMask = w[0] != 0; i += 2
            case .depthFunc: depthFunc = w[0]; i += 2
            case .colourMask: colourMask = w[0]; i += 2
            case .clearColour: clearColour = MTLClearColor(red: Double(f[0]), green: Double(f[1]), blue: Double(f[2]), alpha: Double(f[3])); i += 5
            case .clearDepth: clearDepth = Double(f[0]); i += 2
            case .clear: clear(w[0]); i += 2
            case .offset: offset = (f[0], f[1]); i += 3
            case .frame:
                let frame = w[1] == 0 ? canvas : self.frame(w[1])
                if w[0] & 1 != 0 {
                    // What was wiped and not drawn on may be looked at from now on.
                    if frame !== into { flushWipe(into) }
                    into = frame
                }
                if w[0] & 2 != 0 { from = frame }
                i += 3
            case .attach:
                let frame = self.frame(w[0]), spot = Int(w[1])
                if passFrame === frame { endPass() }
                frame.spots[spot] = Frame.Spot(image: w[2] == 0 ? nil : image(w[2]), level: Int(w[3]), layer: Int(w[4]))
                i += 6
            case .attachBuffer:
                let frame = self.frame(w[0])
                if passFrame === frame { endPass() }
                frame.spots[Int(w[1])] = Frame.Spot(image: w[2] == 0 ? nil : image(w[2]))
                i += 4
            case .drawBuffers:
                let n = Int(w[1]), frame = w[0] == 0 ? canvas : self.frame(w[0])
                if passFrame === frame { endPass() }
                frame.draws = (0..<n).map { Int(w[2 + $0]) }
                i += 3 + n
            case .texture: store(w); i += 8
            case .parameter: images[w[0]]?.set(w[1], w[2]); i += 4
            case .pixels: write(w); i += 12
            case .mips:
                if let own = images[w[0]], let texture = own.texture, texture.mipmapLevelCount > 1 {
                    copying().generateMipmaps(for: texture)
                    for level in 1..<texture.mipmapLevelCount { for layer in 0..<max(texture.arrayLength, texture.depth >> level) { own.fill(level, layer) } }
                }
                i += 2
            case .copy: copy(w); i += 10
            case .drop: drop(w[0], w[1]); i += 3
            case .array: list = w[0] == 0 ? plain : lists[w[0]] ?? { let made = List(); lists[w[0]] = made; return made }(); i += 2
            case .attribute:
                let at = Int(w[0])
                list.attributes[at].size = Int(w[1]); list.attributes[at].stride = Int(w[2])
                list.offsets[at] = Int(w[3]); list.numbers[at] = self.numbers(w[4])
                i += 6
            case .enableAttribute: list.attributes[Int(w[0])].on = true; i += 2
            case .divisor: list.attributes[Int(w[0])].divisor = Int(w[1]); i += 3
            case .elements: list.elements = w[0] == 0 ? nil : self.numbers(w[0]); i += 2
            case .data:
                let own = self.numbers(w[0])
                if w[1] >= 0 { own.memory = taken.removeValue(forKey: w[1])?.memory } else { own.memory = device.makeBuffer(length: max(4, Int(w[2])), options: .storageModeShared) }
                i += 4
            case .subData:
                if let own = numbers[w[0]], let old = own.memory, let (part, bytes) = taken.removeValue(forKey: w[2]), let new = device.makeBuffer(length: old.length, options: .storageModeShared) {
                    new.contents().copyMemory(from: old.contents(), byteCount: old.length)
                    (new.contents() + Int(w[1])).copyMemory(from: part.contents(), byteCount: min(bytes, old.length - Int(w[1])))
                    own.memory = new
                }
                i += 4
            case .renderbuffer:
                let own = image(w[0])
                own.format = Names.format(w[2])
                own.texture = sampled(own.format.metal, Int(w[3]), Int(w[4]), Int(w[1]))
                own.empty()
                i += 6
            case .blit: copyFrame(w); i += 11
            case .draw:
                if let pass = begin() { pass.drawPrimitives(type: Names.primitive(w[0]), vertexStart: Int(w[1]), vertexCount: Int(w[2]), instanceCount: Int(w[3])) }
                i += 5
            case .drawElements:
                if let pass = begin(), let elements = list.elements?.memory { pass.drawIndexedPrimitives(type: Names.primitive(w[0]), indexCount: Int(w[1]), indexType: w[2] == 5125 ? .uint32 : .uint16, indexBuffer: elements, indexBufferOffset: Int(w[3]), instanceCount: Int(w[4])) }
                i += 6
            case .fence: done.expect(w[0], at: commands()); commit(); i += 2
            case .read: read(w); i += 7
            case .beginQuery: commit(); query = w[0]; i += 2
            case .endQuery: if query != 0 { if buffer == nil { _ = commands() }; done.last(query) }; commit(); query = 0; i += 1
            case .screen: resize(Int(w[0]), Int(w[1])); i += 3
            case .shown:
                let buffer = commands()
                endPass(); endCopying()
                shown(screen.texture!, buffer)
                done.shows(buffer)
                commit()
                i += 1
            case .keep: keep(); i += 1
            case .fresh: fresh(); i += 1
            }
        }
    }

    // MARK: - Things

    /// Somebody new draws here, and whoever did before has let go of it.
    private func fresh() {
        endPass()
        endCopying()
        (images, numbers, frames, lists, running, taken) = ([:], [:], [:], [:], [:], [:])
        units = [[Image?]](repeating: [nil, nil, nil], count: 32)
        (program, list, into, from) = (nil, plain, canvas, canvas)
        plain.attributes = [List.Attribute](repeating: List.Attribute(), count: 8)
        plain.elements = nil
        able = [false, false, false, false, false]
        (factors, equation, colourMask, depthMask, depthFunc) = ([1, 0, 1, 0], 32774, 15, true, 513)
        (blendColour, clearColour, clearDepth, offset) = ((0, 0, 0, 0), MTLClearColor(), 1, (0, 0))
    }

    /// The picture on the canvas as it is now, to stand before what is drawn from now on.
    private func keep() {
        guard let texture = screen.texture else { return }
        let shape = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: texture.pixelFormat, width: texture.width, height: texture.height, mipmapped: false)
        shape.usage = .shaderRead
        shape.storageMode = .private
        guard let copy = device.makeTexture(descriptor: shape) else { return }
        copying().copy(from: texture, to: copy)
        kept = copy
    }
    /// The picture that `keep` has kept, until somebody takes it away.
    public var kept: MTLTexture?

    private func image(_ id: Int32) -> Image { images[id] ?? { let made = Image(); images[id] = made; return made }() }
    private func frame(_ id: Int32) -> Frame { frames[id] ?? { let made = Frame(); frames[id] = made; return made }() }
    private func numbers(_ id: Int32) -> Numbers { numbers[id] ?? { let made = Numbers(); numbers[id] = made; return made }() }

    private func drop(_ kind: Int32, _ id: Int32) {
        switch kind {
        case 0, 3: images[id] = nil
        case 1: numbers[id] = nil
        case 2: if let frame = frames.removeValue(forKey: id) { if passFrame === frame { endPass() }; if into === frame { into = canvas }; if from === frame { from = canvas } }
        case 4: running[id] = nil
        case 6: lists[id] = nil
        default: done.forget(id)
        }
    }

    private func resize(_ width: Int, _ height: Int) {
        guard screen.texture?.width != width || screen.texture?.height != height else { return }
        endPass()
        let shape = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: screen.format.metal, width: max(1, width), height: max(1, height), mipmapped: false)
        shape.usage = [.renderTarget, .shaderRead]
        shape.storageMode = .private
        screen.texture = device.makeTexture(descriptor: shape)
        screen.set(10241, 9729); screen.set(10242, 33071); screen.set(10243, 33071)
        canvas.wiped[0] = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
    }

    private func sampled(_ format: MTLPixelFormat, _ width: Int, _ height: Int, _ wanted: Int) -> MTLTexture? {
        // Every card knows four. The simulator knows no two, and ends an app that asks for them.
        let samples = wanted < 2 ? 1 : device.supportsTextureSampleCount(wanted) ? wanted : 4
        let shape = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
        if samples > 1 { shape.textureType = .type2DMultisample; shape.sampleCount = samples }
        shape.usage = .renderTarget
        shape.storageMode = .private
        return device.makeTexture(descriptor: shape)
    }

    private func store(_ w: UnsafePointer<Int32>) {
        let own = image(w[0])
        own.kind = Int(w[1])
        own.format = Names.format(w[3])
        let shape = MTLTextureDescriptor()
        shape.textureType = [.type2D, .type3D, .type2DArray][own.kind]
        shape.pixelFormat = own.format.metal
        shape.width = Int(w[4]); shape.height = Int(w[5])
        if own.kind == 1 { shape.depth = Int(w[6]) } else if own.kind == 2 { shape.arrayLength = Int(w[6]) }
        shape.mipmapLevelCount = Int(w[2])
        shape.usage = [.shaderRead, .renderTarget]
        shape.storageMode = .private
        own.texture = device.makeTexture(descriptor: shape)
        own.empty()
        if own.texture == nil { log("error: no room for a picture of \(w[4]) by \(w[5]) by \(w[6])") }
    }

    private func write(_ w: UnsafePointer<Int32>) {
        guard let own = images[w[0]], let texture = own.texture, let (memory, bytes) = taken.removeValue(forKey: w[10]) else { return }
        let level = Int(w[1]), width = Int(w[5]), height = Int(w[6]), depth = Int(w[7]), all = width * height * depth
        var source = memory
        if own.format.halves, w[9] == 5126 {
            guard let halves = device.makeBuffer(length: max(4, all * own.format.bytes), options: .storageModeShared) else { return }
            Halves.from(memory.contents().assumingMemoryBound(to: Float.self), into: halves.contents().assumingMemoryBound(to: UInt16.self), count: all * own.format.parts)
            source = halves
        } else if bytes < all * own.format.bytes { return log("error: \(bytes) bytes are too few for a picture of \(width) by \(height) by \(depth)") }
        for i in 0..<depth { own.fill(level, own.kind == 0 ? 0 : Int(w[4]) + i) }
        let row = width * own.format.bytes, encoder = copying()
        if own.kind == 1 {
            encoder.copy(from: source, sourceOffset: 0, sourceBytesPerRow: row, sourceBytesPerImage: row * height, sourceSize: MTLSize(width: width, height: height, depth: depth), to: texture, destinationSlice: 0, destinationLevel: level, destinationOrigin: MTLOrigin(x: Int(w[2]), y: Int(w[3]), z: Int(w[4])))
        } else {
            for i in 0..<depth {
                encoder.copy(from: source, sourceOffset: i * row * height, sourceBytesPerRow: row, sourceBytesPerImage: row * height, sourceSize: MTLSize(width: width, height: height, depth: 1), to: texture, destinationSlice: own.kind == 2 ? Int(w[4]) + i : 0, destinationLevel: level, destinationOrigin: MTLOrigin(x: Int(w[2]), y: Int(w[3]), z: 0))
            }
        }
    }

    /// From what is being read into a layer of a volume or a stack.
    private func copy(_ w: UnsafePointer<Int32>) {
        guard let own = images[w[0]], let to = own.texture, let spot = from.spots.first, let image = spot.image, let texture = image.texture else { return }
        own.fill(Int(w[1]), Int(w[4]))
        copying().copy(
            from: texture, sourceSlice: image.kind == 2 ? spot.layer : 0, sourceLevel: spot.level, sourceOrigin: MTLOrigin(x: Int(w[5]), y: Int(w[6]), z: image.kind == 1 ? spot.layer : 0),
            sourceSize: MTLSize(width: Int(w[7]), height: Int(w[8]), depth: 1),
            to: to, destinationSlice: own.kind == 2 ? Int(w[4]) : 0, destinationLevel: Int(w[1]), destinationOrigin: MTLOrigin(x: Int(w[2]), y: Int(w[3]), z: own.kind == 1 ? Int(w[4]) : 0))
    }

    private func read(_ w: UnsafePointer<Int32>) {
        guard let spot = from.spots.first, let texture = spot.image?.texture, let own = numbers[w[4]], let to = own.memory else { return }
        let row = Int(w[2]) * 4
        copying().copy(from: texture, sourceSlice: 0, sourceLevel: spot.level, sourceOrigin: MTLOrigin(x: Int(w[0]), y: Int(w[1]), z: 0), sourceSize: MTLSize(width: Int(w[2]), height: Int(w[3]), depth: 1), to: to, destinationOffset: Int(w[5]), destinationBytesPerRow: row, destinationBytesPerImage: row * Int(w[3]))
        own.written = count
    }

    /// One black pixel of each kind, for where a program looks and nobody has given it anything.
    private static func makeBlanks(_ device: MTLDevice, _ queue: MTLCommandQueue) throws -> [Image] {
        let black: [UInt8] = [0, 0, 0, 255]
        guard let bytes = device.makeBuffer(bytes: black, length: 4, options: .storageModeShared), let buffer = queue.makeCommandBuffer(), let encoder = buffer.makeBlitCommandEncoder() else { throw Trouble("This card takes no commands") }
        let all = [MTLTextureType.type2D, .type3D, .type2DArray].enumerated().map { kind, type in
            let own = Image(), shape = MTLTextureDescriptor()
            own.kind = kind
            shape.textureType = type
            shape.pixelFormat = .rgba8Unorm
            shape.usage = .shaderRead
            shape.storageMode = .private
            own.texture = device.makeTexture(descriptor: shape)
            own.set(10241, 9728)
            if let texture = own.texture { encoder.copy(from: bytes, sourceOffset: 0, sourceBytesPerRow: 4, sourceBytesPerImage: 4, sourceSize: MTLSize(width: 1, height: 1, depth: 1), to: texture, destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin()) }
            return own
        }
        encoder.endEncoding()
        buffer.commit()
        return all
    }

    func sampler(_ how: [Int32]) -> MTLSamplerState {
        if let made = samplers[how] { return made }
        let shape = MTLSamplerDescriptor()
        shape.minFilter = [9728, 9984, 9986].contains(how[0]) ? .nearest : .linear
        shape.mipFilter = [9728, 9729].contains(how[0]) ? .notMipmapped : [9984, 9985].contains(how[0]) ? .nearest : .linear
        shape.magFilter = how[1] == 9728 ? .nearest : .linear
        shape.sAddressMode = Names.wrap(how[2]); shape.tAddressMode = Names.wrap(how[3]); shape.rAddressMode = Names.wrap(how[4])
        if how[5] != 0 { shape.compareFunction = Names.compare(how[6]) }
        shape.maxAnisotropy = Int(how[7])
        let made = device.makeSamplerState(descriptor: shape)!
        samplers[how] = made
        return made
    }

    // MARK: - Passes

    private func commands() -> MTLCommandBuffer {
        if let buffer { return buffer }
        let made = queue.makeCommandBuffer()!
        buffer = made
        count += 1
        memory.begin()
        done.begins(made, query: query, memory: memory) { [refused] in refused("lost", $0) }
        return made
    }

    private func commit() {
        endPass(); endCopying()
        guard let buffer else { return }
        self.buffer = nil
        passes = 0
        if let each {
            let name = names.joined(separator: ", ")
            buffer.label = name
            buffer.addCompletedHandler { each($0.error == nil ? name : "FAILED \(name)", ($0.gpuEndTime - $0.gpuStartTime) * 1000) }
            names = []
        }
        memory.end()
        buffer.commit()
        // A long queue would count against the time that the system gives each of them, and nobody but the script waits here.
        done.wait(for: together == 0 ? 0 : 8)
    }

    private func copying() -> MTLBlitCommandEncoder {
        flushWipe(into)
        if from !== into { flushWipe(from) }
        if let blit { return blit }
        endPass()
        let made = commands().makeBlitCommandEncoder()!
        blit = made
        return made
    }

    private func endCopying() { blit?.endEncoding(); blit = nil }
    private func endPass() { pass?.endEncoding(); pass = nil; passFrame = nil }

    private func clear(_ what: Int32) {
        if able[3], what == 16384 { return fill() }
        if passFrame === into { endPass() }
        if what & 16384 != 0 { for (at, spot) in into.draws.enumerated() where spot >= 0 && into.spots[at].image != nil { into.wiped[at] = clearColour } }
        if what & 256 != 0, depthMask { into.wipedDepth = clearDepth }
    }

    /// Wipes a part of a picture: Metal only knows how to wipe all of it.
    private func fill() {
        if passFrame !== into || pass == nil { openPass(into, covers: false) }
        guard let pass, let pipeline = ownPipeline(passShape, "fill"), let cut = cut() else { return }
        pass.setRenderPipelineState(pipeline)
        if passShape.depth != .invalid { pass.setDepthStencilState(depthState(7 << 1)) }
        pass.setCullMode(.none)
        pass.setDepthBias(0, slopeScale: 0, clamp: 0)
        pass.setViewport(MTLViewport(originX: 0, originY: 0, width: Double(passSize.0), height: Double(passSize.1), znear: 0, zfar: 1))
        pass.setScissorRect(cut)
        var part = SIMD4<Float>(0, 0, 1, 1), tone = SIMD4<Float>(Float(clearColour.red), Float(clearColour.green), Float(clearColour.blue), Float(clearColour.alpha))
        pass.setVertexBytes(&part, length: 16, index: 0)
        pass.setFragmentBytes(&tone, length: 16, index: 0)
        pass.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        told = Told()
    }

    /// Something is to be read that was wiped and not drawn on since.
    private func flushWipe(_ frame: Frame) {
        guard !frame.wiped.isEmpty || frame.wipedDepth != nil else { return }
        openPass(frame, covers: false)
        endPass()
    }

    private func describe(_ spot: Frame.Spot, _ to: MTLRenderPassAttachmentDescriptor) {
        to.texture = spot.image?.texture
        to.level = spot.level
        if spot.image?.kind == 2 { to.slice = max(0, spot.layer) } else if spot.image?.kind == 1 { to.depthPlane = max(0, spot.layer) }
    }

    private func openPass(_ frame: Frame, covers: Bool) {
        endPass(); endCopying()
        // The system takes the card away from whoever keeps it busy for seconds with one command buffer. A picture that is made
        // anew after a jump has hundreds of passes, and one of many has ten to twenty.
        if passes >= together { commit() }
        passes += 1
        let shape = MTLRenderPassDescriptor()
        passShape = Shape()
        passSize = (Int.max, Int.max)
        for (at, spot) in frame.draws.enumerated() where spot >= 0 {
            guard let image = frame.spots[at].image, let texture = image.texture else { continue }
            let to = shape.colorAttachments[at]!
            describe(frame.spots[at], to)
            let isEmpty = image.fill(frame.spots[at].level, frame.spots[at].layer)
            if let colour = frame.wiped[at] { to.loadAction = .clear; to.clearColor = colour } else { to.loadAction = covers ? .dontCare : isEmpty ? .clear : .load; to.clearColor = MTLClearColor() }
            to.storeAction = .store
            passShape.colours[at] = texture.pixelFormat
            passShape.samples = texture.sampleCount
            passSize = (min(passSize.0, max(1, texture.width >> frame.spots[at].level)), min(passSize.1, max(1, texture.height >> frame.spots[at].level)))
        }
        if let image = frame.spots[8].image, let texture = image.texture {
            let to = shape.depthAttachment!, isEmpty = image.fill(frame.spots[8].level, frame.spots[8].layer)
            describe(frame.spots[8], to)
            if let depth = frame.wipedDepth { to.loadAction = .clear; to.clearDepth = depth } else { to.loadAction = isEmpty ? .clear : .load; to.clearDepth = 1 }
            to.storeAction = .store
            passShape.depth = texture.pixelFormat
            passShape.samples = texture.sampleCount
            passSize = (min(passSize.0, texture.width), min(passSize.1, texture.height))
        }
        frame.wiped = [:]; frame.wipedDepth = nil
        pass = commands().makeRenderCommandEncoder(descriptor: shape)
        pass?.setFrontFacing(.clockwise) // counterclockwise in WebGL, and upside down here
        passFrame = frame
        told = Told()
    }

    /// Everything is as the next thing to draw wants it, or nil when it cannot be drawn.
    private func begin() -> MTLRenderCommandEncoder? {
        guard let program else { return nil }
        let own = program.program
        if !leavesOut.isEmpty, leavesOut.contains(own.name) { return nil }
        if together == 0, pass != nil, drawn { commit() }
        drawn = true
        if passFrame !== into || pass == nil {
            // A triangle that covers everything needs nothing of what was there before.
            let whole = own.covers && !able[0] && !able[1] && !able[3] && colourMask == 15 && viewport.originX == 0 && viewport.originY == 0 && covers(into)
            openPass(into, covers: whole)
        }
        guard let pass else { return nil }
        guard let pipeline = pipeline(program) else { return nil }
        draws += 1
        if each != nil, names.last != own.name { names.append(own.name) }
        if told.pipeline != ObjectIdentifier(pipeline) { pass.setRenderPipelineState(pipeline); told.pipeline = ObjectIdentifier(pipeline) }
        if passShape.depth != .invalid {
            let depth = able[1] ? Int(depthFunc - 512) << 1 | (depthMask ? 1 : 0) : 7 << 1
            if told.depth != depth { pass.setDepthStencilState(depthState(depth)); told.depth = depth }
            let wanted = able[4] ? offset : (0, 0)
            if told.offset != wanted { pass.setDepthBias(wanted.1, slopeScale: wanted.0, clamp: 0); told.offset = wanted }
        }
        if told.cull != able[2] { pass.setCullMode(able[2] ? .back : .none); told.cull = able[2] }
        if told.viewport.map({ $0.originX != viewport.originX || $0.originY != viewport.originY || $0.width != viewport.width || $0.height != viewport.height }) ?? true { pass.setViewport(viewport); told.viewport = viewport }
        guard let cut = cut() else { return nil }
        if told.scissor.map({ $0.x != cut.x || $0.y != cut.y || $0.width != cut.width || $0.height != cut.height }) ?? true { pass.setScissorRect(cut); told.scissor = cut }
        if able[0], factors.contains(where: { $0 >= 32769 && $0 <= 32772 }), told.blend.map({ $0 != blendColour }) ?? true { pass.setBlendColor(red: blendColour.0, green: blendColour.1, blue: blendColour.2, alpha: blendColour.3); told.blend = blendColour }

        for image in own.images {
            let bound = units[program.units[image.place] ?? 0][image.kind], source = bound?.texture == nil ? blank[image.kind] : bound!
            let texture = source.texture!
            if image.corners >= 0, told.images[image.corners] != ObjectIdentifier(texture) { pass.setVertexTexture(texture, index: image.corners); told.images[image.corners] = ObjectIdentifier(texture) }
            if image.points >= 0, told.images[32 + image.points] != ObjectIdentifier(texture) { pass.setFragmentTexture(texture, index: image.points); told.images[32 + image.points] = ObjectIdentifier(texture) }
            guard image.cornersSampler >= 0 || image.pointsSampler >= 0 else { continue }
            let sampler = source.sampler(self)
            if image.cornersSampler >= 0, told.samplers[image.cornersSampler] != ObjectIdentifier(sampler) { pass.setVertexSamplerState(sampler, index: image.cornersSampler); told.samplers[image.cornersSampler] = ObjectIdentifier(sampler) }
            if image.pointsSampler >= 0, told.samplers[32 + image.pointsSampler] != ObjectIdentifier(sampler) { pass.setFragmentSamplerState(sampler, index: image.pointsSampler); told.samplers[32 + image.pointsSampler] = ObjectIdentifier(sampler) }
        }
        if !program.block.isEmpty, own.blocks != [-1, -1] {
            if program.place?.of != count { let (buffer, at) = memory.put(program.block); program.place = (count, buffer, at) }
            let place = program.place!
            if own.blocks[0] >= 0 { pass.setVertexBuffer(place.buffer, offset: place.at, index: own.blocks[0]) }
            if own.blocks[1] >= 0 { pass.setFragmentBuffer(place.buffer, offset: place.at, index: own.blocks[1]) }
        }
        for (place, _) in own.corners {
            if list.attributes[place].on, let memory = list.numbers[place]?.memory { pass.setVertexBuffer(memory, offset: list.offsets[place], index: 16 + place) } else { pass.setVertexBuffer(one, offset: 0, index: 16 + place) }
        }
        return pass
    }

    /// The part of the picture that may be drawn on, or nil when there is nothing of it.
    private func cut() -> MTLScissorRect? {
        guard able[3] else { return MTLScissorRect(x: 0, y: 0, width: passSize.0, height: passSize.1) }
        let x = min(scissor.x, passSize.0), y = min(scissor.y, passSize.1), width = min(scissor.width, passSize.0 - x), height = min(scissor.height, passSize.1 - y)
        return width > 0 && height > 0 ? MTLScissorRect(x: x, y: y, width: width, height: height) : nil
    }

    private func covers(_ frame: Frame) -> Bool {
        frame.draws.enumerated().allSatisfy { at, spot in
            guard spot >= 0, let texture = frame.spots[at].image?.texture else { return true }
            return Double(texture.width >> frame.spots[at].level) <= viewport.width && Double(texture.height >> frame.spots[at].level) <= viewport.height
        }
    }

    private func depthState(_ how: Int) -> MTLDepthStencilState {
        if let made = depths[how] { return made }
        let shape = MTLDepthStencilDescriptor()
        shape.depthCompareFunction = MTLCompareFunction(rawValue: UInt(how >> 1)) ?? .always
        shape.isDepthWriteEnabled = how & 1 != 0
        let made = device.makeDepthStencilState(descriptor: shape)!
        depths[how] = made
        return made
    }

    private func function(_ name: String) -> MTLFunction? {
        if let made = functions[name] { return made }
        let made = library.makeFunction(name: name)
        functions[name] = made
        return made
    }

    private func pipeline(_ running: Running) -> MTLRenderPipelineState? {
        let own = running.program
        guard let number = index[own.id] else { return nil }
        // Only what the program reads tells one list of corners from another.
        let corners = own.corners.map { list.attributes[$0.place].on ? list.attributes[$0.place] : List.Attribute() }
        let way = Way(program: number, shape: passShape, list: corners, blend: able[0] ? factors + [equation] : [], mask: colourMask)
        if let made = pipelines[way] { return made }
        let from = DispatchTime.now(), shape = MTLRenderPipelineDescriptor()
        shape.label = own.name
        shape.vertexFunction = function(own.vertex)
        shape.fragmentFunction = function(own.fragment)
        shape.rasterSampleCount = passShape.samples
        shape.depthAttachmentPixelFormat = passShape.depth
        for (at, format) in passShape.colours.enumerated() where format != .invalid {
            let to = shape.colorAttachments[at]!
            to.pixelFormat = format
            to.writeMask = [colourMask & 1 != 0 ? .red : [], colourMask & 2 != 0 ? .green : [], colourMask & 4 != 0 ? .blue : [], colourMask & 8 != 0 ? .alpha : []]
            guard able[0] else { continue }
            to.isBlendingEnabled = true
            to.sourceRGBBlendFactor = Names.factor(factors[0]); to.destinationRGBBlendFactor = Names.factor(factors[1])
            to.sourceAlphaBlendFactor = Names.factor(factors[2]); to.destinationAlphaBlendFactor = Names.factor(factors[3])
            to.rgbBlendOperation = Names.operation(equation); to.alphaBlendOperation = Names.operation(equation)
        }
        if !corners.isEmpty {
            let vertex = MTLVertexDescriptor()
            for ((place, size), told) in zip(own.corners, corners) {
                vertex.attributes[place].bufferIndex = 16 + place
                vertex.attributes[place].offset = 0
                vertex.attributes[place].format = Names.floats(told.on ? told.size : size)
                let layout = vertex.layouts[16 + place]!
                layout.stride = told.on ? told.stride : 16
                layout.stepFunction = !told.on ? .constant : told.divisor > 0 ? .perInstance : .perVertex
                layout.stepRate = told.on ? max(1, told.divisor) : 0
            }
            shape.vertexDescriptor = vertex
        }
        do {
            let made = try device.makeRenderPipelineState(descriptor: shape)
            pipelines[way] = made
            ready = (ready.count + 1, ready.seconds + Double(DispatchTime.now().uptimeNanoseconds - from.uptimeNanoseconds) / 1e9)
            return made
        } catch {
            log("error: \(own.name) (\(own.vertex), \(own.fragment)): \(error)")
            return nil
        }
    }

    // MARK: - From one frame into another

    private func copyFrame(_ w: UnsafePointer<Int32>) {
        let what = w[8], colour = what & 16384 != 0
        flushWipe(from)
        let source = from.spots[colour ? 0 : 8]
        guard let image = source.image?.texture else { return }
        if image.sampleCount > 1 {
            guard let own = into.spots[colour ? 0 : 8].image, let to = own.texture else { return }
            own.fill(0, 0)
            let shape = MTLRenderPassDescriptor(), at: MTLRenderPassAttachmentDescriptor = colour ? shape.colorAttachments[0] : shape.depthAttachment
            at.texture = image
            at.loadAction = .load
            at.storeAction = .multisampleResolve
            at.resolveTexture = to
            endPass(); endCopying()
            commands().makeRenderCommandEncoder(descriptor: shape)?.endEncoding()
            return
        }
        let size = (Int(w[2] - w[0]), Int(w[3] - w[1])), wanted = (Int(w[6] - w[4]), Int(w[7] - w[5]))
        guard let to = into.spots[colour ? 0 : 8].image?.texture else { return }
        let spot = into.spots[colour ? 0 : 8]
        spot.image?.fill(spot.level, spot.layer)
        if size == wanted, to.pixelFormat == image.pixelFormat {
            flushWipe(into)
            copying().copy(from: image, sourceSlice: 0, sourceLevel: source.level, sourceOrigin: MTLOrigin(x: Int(w[0]), y: Int(w[1]), z: 0), sourceSize: MTLSize(width: size.0, height: size.1, depth: 1), to: to, destinationSlice: 0, destinationLevel: into.spots[0].level, destinationOrigin: MTLOrigin(x: Int(w[4]), y: Int(w[5]), z: 0))
            return
        }
        let frame = into
        openPass(frame, covers: false)
        guard let pass, let pipeline = ownPipeline(passShape, "look") else { return }
        pass.setRenderPipelineState(pipeline)
        pass.setViewport(MTLViewport(originX: Double(w[4]), originY: Double(w[5]), width: Double(wanted.0), height: Double(wanted.1), znear: 0, zfar: 1))
        var part = SIMD4<Float>(Float(w[0]) / Float(image.width), Float(w[1]) / Float(image.height), Float(w[2]) / Float(image.width), Float(w[3]) / Float(image.height))
        pass.setVertexBytes(&part, length: 16, index: 0)
        pass.setFragmentTexture(image, index: 0)
        pass.setFragmentSamplerState(sampler([w[9] == 9728 ? 9728 : 9729, w[9] == 9728 ? 9728 : 9729, 33071, 33071, 33071, 0, 515, 1]), index: 0)
        pass.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        endPass()
    }

    private struct Own: Hashable { var shape: Shape, name: String }
    private lazy var own: MTLLibrary? = try? device.makeLibrary(source: Self.own, options: nil)
    private func ownPipeline(_ shape: Shape, _ name: String) -> MTLRenderPipelineState? {
        if let made = owns[Own(shape: shape, name: name)] { return made }
        let how = MTLRenderPipelineDescriptor()
        how.vertexFunction = own?.makeFunction(name: "corner")
        how.fragmentFunction = own?.makeFunction(name: name)
        how.rasterSampleCount = shape.samples
        for (at, format) in shape.colours.enumerated() { how.colorAttachments[at].pixelFormat = format }
        how.depthAttachmentPixelFormat = shape.depth
        let made = try? device.makeRenderPipelineState(descriptor: how)
        owns[Own(shape: shape, name: name)] = made
        return made
    }

    /// `look` lays a picture over another at another size, and the rows of both begin at the foot. `fill` wipes.
    private static let own = """
    #include <metal_stdlib>
    using namespace metal;
    struct Corner { float4 at [[position]]; float2 uv; };
    vertex Corner corner(uint i [[vertex_id]], constant float4 &part [[buffer(0)]]) {
        float2 c = float2(i & 1, i >> 1);
        return { float4(c.x * 2 - 1, 1 - c.y * 2, 0, 1), mix(part.xy, part.zw, c) };
    }
    fragment float4 look(Corner in [[stage_in]], texture2d<float> picture [[texture(0)]], sampler how [[sampler(0)]]) { return picture.sample(how, in.uv); }
    struct Four { float4 a [[color(0)]]; float4 b [[color(1)]]; float4 c [[color(2)]]; float4 d [[color(3)]]; };
    fragment Four fill(constant float4 &tone [[buffer(0)]]) { return { tone, tone, tone, tone }; }
    """
}

public struct Trouble: Error, CustomStringConvertible { public let description: String; init(_ words: String) { description = words } }
