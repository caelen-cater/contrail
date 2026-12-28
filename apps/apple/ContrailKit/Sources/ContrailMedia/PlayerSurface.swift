import AVFoundation
@preconcurrency import LiveKitWebRTC
import SwiftUI

/// The picture of the cast, as large as fits, on black.
public struct PlayerSurface: View {
    private let player: ScreenPlayer
    public init(_ player: ScreenPlayer) { self.player = player }

    public var body: some View {
        ZStack {
            Color.black
            switch player.surface {
            case .nothing: EmptyView()
            case .film(let film): FilmView(film: film) { [weak player] in player?.filmIsVisible(film) }.id(ObjectIdentifier(film))
            case .picture(let picture): Image(decorative: picture, scale: 1).resizable().scaledToFit()
            case .mirror(let track):
                MirrorView(track: track).id(ObjectIdentifier(track))
                    .aspectRatio(player.mirrorSize.map { $0.width / max(1, $0.height) }, contentMode: .fit)
            }
        }
        .ignoresSafeArea()
    }
}

#if os(macOS)
typealias PlatformView = NSView
typealias PlatformViewRepresentable = NSViewRepresentable
#else
typealias PlatformView = UIView
typealias PlatformViewRepresentable = UIViewRepresentable
#endif

/// A view whose layer shows a film, and that says when its first picture is there.
private final class FilmLayerView: PlatformView {
    let screen = AVPlayerLayer()
    private var watch: NSKeyValueObservation?

    init(_ film: AVPlayer, visible: @escaping @MainActor () -> Void) {
        super.init(frame: .zero)
        screen.player = film
        screen.videoGravity = .resizeAspect
        #if os(macOS)
        wantsLayer = true
        layer?.addSublayer(screen)
        #else
        layer.addSublayer(screen)
        #endif
        watch = screen.observe(\.isReadyForDisplay, options: [.initial, .new]) { layer, _ in
            if layer.isReadyForDisplay { DispatchQueue.main.async { MainActor.assumeIsolated(visible) } }
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    #if os(macOS)
    override func layout() {
        super.layout()
        fit()
    }
    #else
    override func layoutSubviews() {
        super.layoutSubviews()
        fit()
    }
    #endif

    private func fit() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        screen.frame = bounds
        CATransaction.commit()
    }
}

private struct FilmView: PlatformViewRepresentable {
    let film: AVPlayer
    let visible: @MainActor () -> Void

    #if os(macOS)
    func makeNSView(context: Context) -> FilmLayerView { FilmLayerView(film, visible: visible) }
    func updateNSView(_: FilmLayerView, context: Context) {}
    #else
    func makeUIView(context: Context) -> FilmLayerView { FilmLayerView(film, visible: visible) }
    func updateUIView(_: FilmLayerView, context: Context) {}
    #endif
}

private struct MirrorView: PlatformViewRepresentable {
    let track: LKRTCVideoTrack

    private func make() -> LKRTCMTLVideoView {
        let view = LKRTCMTLVideoView(frame: .zero)
        track.add(view)
        return view
    }

    #if os(macOS)
    func makeNSView(context: Context) -> LKRTCMTLVideoView { make() }
    func updateNSView(_: LKRTCMTLVideoView, context: Context) {}
    static func dismantleNSView(_ view: LKRTCMTLVideoView, coordinator: ()) {}
    #else
    func makeUIView(context: Context) -> LKRTCMTLVideoView { make() }
    func updateUIView(_: LKRTCMTLVideoView, context: Context) {}
    #endif
}
