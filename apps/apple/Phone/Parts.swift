import ContrailKit
import ContrailLook
import ContrailMedia
import ContrailSky
import SwiftUI

/// An iPad that stands somewhere as a display would show this.
@MainActor
func displayOnPad(_ model: DisplayModel, _ scene: SkyScene, _ player: ScreenPlayer) -> some View {
    DisplayStage(model, scene: scene) { PlayerSurface(player) }
}
