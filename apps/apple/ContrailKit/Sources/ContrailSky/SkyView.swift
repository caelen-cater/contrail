#if canImport(MetalKit)
import MetalKit
import SwiftUI

/// Shows a sky. Before there is one, the colours of the hour.
public struct SkyView: View {
    private let scene: SkyScene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(_ scene: SkyScene) { self.scene = scene }

    public var body: some View {
        ZStack {
            LinearGradient(stops: zip(scene.backdrop, [0, 0.36, 0.61, 0.83, 0.955, 1]).map { colour, at in
                Gradient.Stop(color: Color(.sRGB, red: colour.x, green: colour.y, blue: colour.z), location: at)
            }, startPoint: .top, endPoint: .bottom)
            MetalSky(scene: scene).opacity(scene.isThere ? 1 : 0).animation(.linear(duration: 0.6), value: scene.isThere)
        }
        .ignoresSafeArea()
        .onChange(of: reduceMotion, initial: true) { scene.moves = !reduceMotion }
        .accessibilityHidden(true)
    }
}

#if os(macOS)
private struct MetalSky: NSViewRepresentable {
    let scene: SkyScene
    func makeCoordinator() -> Drawer { Drawer(scene) }
    func makeNSView(context: Context) -> MTKView { context.coordinator.make() }
    func updateNSView(_: MTKView, context: Context) {}
}
#else
private struct MetalSky: UIViewRepresentable {
    let scene: SkyScene
    func makeCoordinator() -> Drawer { Drawer(scene) }
    func makeUIView(context: Context) -> MTKView { context.coordinator.make() }
    func updateUIView(_: MTKView, context: Context) {}
}
#endif

@MainActor
private final class Drawer: NSObject, MTKViewDelegate {
    private let scene: SkyScene
    init(_ scene: SkyScene) { self.scene = scene }

    func make() -> MTKView {
        let view = MTKView(frame: .zero, device: MTLCreateSystemDefaultDevice())
        view.colorPixelFormat = .bgra8Unorm
        // The colours were chosen by eye on an ordinary display. A wide one would make them louder.
        (view.layer as? CAMetalLayer)?.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        // An aircraft crosses the picture in minutes. More frames would only cost more.
        view.preferredFramesPerSecond = 30
        view.framebufferOnly = true
        view.delegate = self
        scene.attach(view)
        return view
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange _: CGSize) { view.isPaused = false }
    func draw(in view: MTKView) { scene.draw(view) }
}
#endif
