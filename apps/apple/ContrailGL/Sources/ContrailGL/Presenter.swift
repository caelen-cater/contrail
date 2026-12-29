import Metal

/// Lays a finished picture on what is shown, the right way up, and over it what is left of the picture before.
final class Presenter {
    private let pipeline: MTLRenderPipelineState

    init(_ device: MTLDevice) throws {
        let library = try device.makeLibrary(source: Self.source, options: nil), shape = MTLRenderPipelineDescriptor()
        shape.vertexFunction = library.makeFunction(name: "corner")
        shape.fragmentFunction = library.makeFunction(name: "lay")
        shape.colorAttachments[0].pixelFormat = .bgra8Unorm
        pipeline = try device.makeRenderPipelineState(descriptor: shape)
    }

    func lay(_ picture: MTLTexture, before: MTLTexture?, by share: Double, on: MTLTexture, _ buffer: MTLCommandBuffer) {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = on
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(picture, index: 0)
        encoder.setFragmentTexture(before ?? picture, index: 1)
        var part = before == nil ? 0 : Float(share)
        encoder.setFragmentBytes(&part, length: 4, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
    }

    private static let source = """
    #include <metal_stdlib>
    using namespace metal;
    struct Corner { float4 at [[position]]; float2 uv; };
    vertex Corner corner(uint i [[vertex_id]]) { float2 c = float2((i << 1) & 2, i & 2); return { float4(c * 2 - 1, 0, 1), c }; }
    fragment float4 lay(Corner in [[stage_in]], texture2d<float> now [[texture(0)]], texture2d<float> before [[texture(1)]], constant float &part [[buffer(0)]]) {
        constexpr sampler how(filter::linear, address::clamp_to_edge);
        float4 seen = now.sample(how, in.uv);
        if (part > 0) seen = mix(seen, before.sample(how, in.uv), part);
        return float4(seen.rgb, 1);
    }
    """
}
