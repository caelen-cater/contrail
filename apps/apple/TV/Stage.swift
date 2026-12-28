import ContrailCore
import ContrailKit
import ContrailMedia
import SwiftUI
import UIKit

/// The one display that this Apple TV is.
@MainActor @Observable
final class Stage {
    let host: DisplayHost
    let player = ScreenPlayer()
    var model: DisplayModel { host.model }

    init() {
        let size = UIScreen.main.nativeBounds.size
        let profile = DeviceProfile(
            name: UIDevice.current.name, kind: .tv, app: "contrail-tvos/0.1",
            capabilities: Capabilities(
                modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)],
                audio: ["opus"], mime: ScreenPlayer.types,
                screen: ScreenSize(width: Int32(max(size.width, size.height)), height: Int32(min(size.width, size.height))), volume: true
            )
        )
        host = DisplayHost(profile: profile, player: player, vault: KeychainVault(), drawer: Drawer())
        // The screen saver would cover a cast, and the system sleeps in the middle of a mirror.
        host.model.isBusy = { UIApplication.shared.isIdleTimerDisabled = $0 }
        host.start()
    }

    func `is`(_ phase: ScenePhase) {
        if phase == .active { host.wake() }
    }
}

struct StageView: View {
    let stage: Stage

    var body: some View {
        ZStack {
            PlayerSurface(stage.player)
            Text(stage.model.invitation.code?.joined(separator: " ") ?? "...")
        }
    }
}
