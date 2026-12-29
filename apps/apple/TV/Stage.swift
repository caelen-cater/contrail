import ContrailGL
import ContrailKit
import ContrailLook
import ContrailMedia
import ContrailSky
import Metal
import SwiftUI
import UIKit

/// The one display that this Apple TV is.
@MainActor @Observable
final class Stage {
    let host: DisplayHost
    let player = ScreenPlayer()
    let sky: SkyStage
    var model: DisplayModel { host.model }

    init() {
        let size = UIScreen.main.nativeBounds.size
        let profile = DeviceProfile(
            name: UIDevice.current.name, kind: .tv, app: "contrail-tvos/\(Bundle.main.shortVersion)",
            capabilities: Capabilities(
                modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)],
                audio: ["opus"], mime: ScreenPlayer.types,
                screen: ScreenSize(width: Int32(max(size.width, size.height)), height: Int32(min(size.width, size.height))), volume: true
            )
        )
        var vault: any Vault = KeychainVault(), drawer = Drawer()
        #if DEBUG
        let staged = Staged()
        if staged.forgets { (vault, drawer) = (MemoryVault(), Drawer(nil)) }
        Staging.hour = staged.hour
        Staging.site = staged.value("SHOWN")
        sky = SkyStage(wish: staged.sky, opens: Self.engine)
        #else
        sky = SkyStage(opens: Self.engine)
        #endif
        host = DisplayHost(profile: profile, player: player, vault: vault, drawer: drawer)
        #if DEBUG
        staged.prepare(host.model)
        #endif
        // The screen saver would cover a cast, and the system sleeps in the middle of a mirror.
        host.model.isBusy = { UIApplication.shared.isIdleTimerDisabled = $0 }
        host.start()
        // The person who opened the app had the remote in their hand, so a question may have buttons.
        host.model.input()
        #if DEBUG
        let puppet = Puppet(display: host.model)
        puppet.more["count"] = { [player, weak puppet] _ in puppet?.counts = await player.counts() }
        puppet.watch(sky)
        staged.obey(puppet)
        #endif
    }

    /// The living sky, drawn without a web view. Where the app was built without the engine there are the finished pictures.
    private static let engine: SkyStage.Opening? = {
        guard let folder = Bundle.main.url(forResource: "engine", withExtension: nil), let library = MTLCreateSystemDefaultDevice()?.makeDefaultLibrary() else { return nil }
        return { EngineSky(folder, library: library, hear: $0, gone: $1) }
    }()

    func `is`(_ phase: ScenePhase) {
        if phase == .active { host.wake() }
    }
}

extension EngineSky: @retroactive LivingSky {}

extension Bundle {
    var shortVersion: String { infoDictionary?["CFBundleShortVersionString"] as? String ?? "0" }
}

struct StageView: View {
    let stage: Stage
    @State private var showsSettings = false

    var body: some View {
        ZStack {
            DisplayStage(stage.model, sky: stage.sky) { PlayerSurface(stage.player) }
            if stage.model.question == nil, !showsSettings {
                // Something has to have the focus, or the remote's presses go nowhere.
                Button { press() } label: { Color.clear }
                    .buttonStyle(UnseenStyle()).focusEffectDisabled().ignoresSafeArea()
                    .onPlayPauseCommand { stage.model.input(); stage.model.togglePause() }
                    .onExitCommand(perform: stage.model.cast == nil ? nil : { stage.model.endCast() })
                    .accessibilityLabel(stage.model.cast == nil ? "Settings" : "Show the code")
            }
            if showsSettings {
                SettingsPanel(model: stage.model) { showsSettings = false }.transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.timingCurve(0.16, 1, 0.3, 1, duration: 0.42), value: showsSettings)
        // Whoever is asked something is asked it in front of everything else.
        .onChange(of: stage.model.question == nil) { _, isQuiet in if !isQuiet { showsSettings = false } }
        .onChange(of: stage.model.cast == nil) { _, isHome in if !isHome { showsSettings = false } }
    }

    private func press() {
        stage.model.input()
        if stage.model.cast == nil { showsSettings = true }
    }
}

private struct UnseenStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.contentShape(Rectangle()) }
}
