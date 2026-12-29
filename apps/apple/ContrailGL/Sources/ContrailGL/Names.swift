import Metal

/// The numbers of WebGL, as Metal calls them. Only what js/context.js lets through is here.
enum Names {
    struct Format {
        let metal: MTLPixelFormat
        /// Bytes of a pixel, and how many numbers it has.
        let bytes, parts: Int
        /// It keeps halves, and may be given whole floats.
        var halves = false
    }

    static func format(_ inner: Int32) -> Format {
        switch inner {
        case 33321: Format(metal: .r8Unorm, bytes: 1, parts: 1)
        case 33323: Format(metal: .rg8Unorm, bytes: 2, parts: 2)
        case 32856: Format(metal: .rgba8Unorm, bytes: 4, parts: 4)
        case 35907: Format(metal: .rgba8Unorm_srgb, bytes: 4, parts: 4)
        case 33325: Format(metal: .r16Float, bytes: 2, parts: 1, halves: true)
        case 33327: Format(metal: .rg16Float, bytes: 4, parts: 2, halves: true)
        case 34842: Format(metal: .rgba16Float, bytes: 8, parts: 4, halves: true)
        case 33326: Format(metal: .r32Float, bytes: 4, parts: 1)
        case 34836: Format(metal: .rgba32Float, bytes: 16, parts: 4)
        case 35898: Format(metal: .rg11b10Float, bytes: 4, parts: 3)
        // Apple's cards have no whole numbers of 24 bits for a depth.
        case 33189, 33190, 36012: Format(metal: .depth32Float, bytes: 4, parts: 1)
        default: fatalError("No picture has the format \(inner)")
        }
    }

    static func factor(_ name: Int32) -> MTLBlendFactor {
        switch name {
        case 0: .zero
        case 1: .one
        case 768: .sourceColor
        case 769: .oneMinusSourceColor
        case 770: .sourceAlpha
        case 771: .oneMinusSourceAlpha
        case 772: .destinationAlpha
        case 773: .oneMinusDestinationAlpha
        case 774: .destinationColor
        case 775: .oneMinusDestinationColor
        case 32769: .blendColor
        case 32770: .oneMinusBlendColor
        case 32771: .blendAlpha
        case 32772: .oneMinusBlendAlpha
        default: fatalError("Nobody mixes by \(name)")
        }
    }

    static func operation(_ name: Int32) -> MTLBlendOperation {
        switch name {
        case 32774: .add
        case 32775: .min
        case 32776: .max
        default: fatalError("Nobody mixes with \(name)")
        }
    }

    static func compare(_ name: Int32) -> MTLCompareFunction { MTLCompareFunction(rawValue: UInt(name - 512)) ?? .always }

    static func primitive(_ name: Int32) -> MTLPrimitiveType {
        switch name {
        case 0: .point
        case 1: .line
        case 3: .lineStrip
        case 4: .triangle
        case 5: .triangleStrip
        default: fatalError("Nobody draws \(name)")
        }
    }

    static func wrap(_ name: Int32) -> MTLSamplerAddressMode { name == 10497 ? .repeat : name == 33648 ? .mirrorRepeat : .clampToEdge }

    static func floats(_ size: Int) -> MTLVertexFormat { [.float, .float2, .float3, .float4][size - 1] }
}
