import ContrailKit
import ContrailLook
import ContrailMedia
import SwiftUI

@main
struct ContrailTVApp: App {
    @State private var stage = Stage()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            StageView(stage: stage)
                .onChange(of: phase, initial: true) { _, phase in stage.is(phase) }
        }
    }
}
