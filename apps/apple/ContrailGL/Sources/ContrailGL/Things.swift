import Metal

/// A texture, or what is drawn into with several samples for a pixel.
final class Image {
    var texture: MTLTexture?
    var format = Names.format(32856)
    /// 0 is flat, 1 a volume, 2 a stack.
    var kind = 0
    /// Levels and layers in which something stands. WebGL promises that new memory is empty, and Metal does not.
    private var filled: Set<Int> = []
    /// Something comes into a level of a layer. Gives back whether there was nothing before.
    @discardableResult func fill(_ level: Int, _ layer: Int) -> Bool { filled.insert(level << 16 | max(0, layer)).inserted }
    func empty() { filled = [] }
    // As WebGL has them before anybody says otherwise.
    private var smaller: Int32 = 9986, larger: Int32 = 9729, wraps: [Int32] = [10497, 10497, 10497], compares: Int32 = 0, compare: Int32 = 515, sharp: Int32 = 1
    private var kept: MTLSamplerState?

    func set(_ what: Int32, _ value: Int32) {
        kept = nil
        switch what {
        case 10240: larger = value
        case 10241: smaller = value
        case 10242: wraps[0] = value
        case 10243: wraps[1] = value
        case 32882: wraps[2] = value
        case 34892: compares = value
        case 34893: compare = value
        case 34046: sharp = max(1, min(16, value))
        default: break
        }
    }

    func sampler(_ card: Card) -> MTLSamplerState {
        if let kept { return kept }
        let made = card.sampler([smaller, larger, wraps[0], wraps[1], wraps[2], compares, compare, sharp])
        kept = made
        return made
    }
}

/// Numbers in the card's memory. New ones get new memory, because a picture on its way may still read the old ones.
final class Numbers {
    var memory: MTLBuffer?
    /// The command buffer in which the card last wrote into them.
    var written = 0
}

final class Frame {
    struct Spot { var image: Image?; var level = 0, layer = 0 }
    /// Eight colours and the depth.
    var spots = [Spot](repeating: Spot(), count: 9)
    var draws: [Int] = [0]
    /// What is wiped before the next thing is drawn.
    var wiped: [Int: MTLClearColor] = [:], wipedDepth: Double?
}

final class List {
    struct Attribute: Hashable { var on = false, size = 0, stride = 0, divisor = 0 }
    var attributes = [Attribute](repeating: Attribute(), count: 8)
    var numbers = [Numbers?](repeating: nil, count: 8)
    var offsets = [Int](repeating: 0, count: 8)
    var elements: Numbers?
}

final class Running {
    let program: Program
    var units: [Int: Int] = [:]
    var block: [UInt8] = []
    /// Where the block lies in this command buffer's memory.
    var place: (of: Int, buffer: MTLBuffer, at: Int)?
    init(_ program: Program) { self.program = program }
}
