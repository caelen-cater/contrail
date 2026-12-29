import ContrailKit
import ContrailSky
import SwiftUI

/// Everything a display shows: the home screen, the cast, and what stands over both. The one goes over into the other
/// through black, and the picture of a cast is put in place or taken away only while it is black, so nobody sees it
/// happen.
public struct DisplayStage<Picture: View>: View {
    private let model: DisplayModel, scene: SkyScene, picture: Picture
    @State private var curtain = Curtain()
    @State private var ink = FaceInk()

    /// - Parameter picture: what plays the cast.
    public init(_ model: DisplayModel, scene: SkyScene, @ViewBuilder picture: () -> Picture) {
        self.model = model
        self.scene = scene
        self.picture = picture()
    }

    public var body: some View {
        GeometryReader { box in
            let vmin = min(box.size.width, box.size.height) / 100
            ZStack {
                picture
                if curtain.hasHome { HomeView(content: FaceContent(model), scene: scene, ink: ink, isIn: curtain.isFaceIn, isAsking: model.question != nil) }
                Color.black.opacity(curtain.black).allowsHitTesting(false)
                if let name = label {
                    CastLabel(name: name, vmin: vmin).transition(.opacity.animation(.easeOut(duration: Tokens.Motion.base).delay(0.35)))
                }
                over(vmin, box.size.width / vmin - 12).padding(6 * vmin)
            }
            .frame(width: box.size.width, height: box.size.height)
        }
        .ignoresSafeArea().background(.black).colorScheme(.dark)
        .onChange(of: model.phase, initial: true) { _, phase in curtain.follow(phase) { model.shows($0) } }
        .onChange(of: SkyWorld(model), initial: true) { _, world in scene.set(world) }
        .onChange(of: scene.look, initial: true) { _, look in if let look { ink.see(look) } }
        .task {
            // The sun moves on, also where nothing else changes.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                scene.set(SkyWorld(model))
            }
        }
    }

    /// Who is about to share, or what is playing when there is nothing to look at.
    private var label: String? {
        guard curtain.isBlack, model.phase == .starting, model.notice == nil, let cast = model.cast else { return nil }
        return cast.isSoundOnly ? cast.title ?? cast.by : cast.by
    }

    /// - Parameter room: how wide it may be, in hundredths of the shorter side.
    @ViewBuilder
    private func over(_ vmin: CGFloat, _ room: CGFloat) -> some View {
        ZStack {
            if model.showsCodeOverCast, model.phase == .live, model.question == nil, model.invitation.problem == nil {
                CornerCode(invitation: model.invitation, vmin: vmin).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .transition(.opacity)
            }
            if let notice = model.notice {
                NoticeView(text: notice, vmin: vmin).frame(maxHeight: .infinity, alignment: .top).transition(.opacity)
            }
            if model.question != nil {
                LinearGradient(colors: [Color(Tokens.Sheet.veil).opacity(0.2), Color(Tokens.Sheet.veil).opacity(0.62)], startPoint: .top, endPoint: .bottom)
                    .padding(-6 * vmin).transition(.opacity)
            }
            if let question = model.question {
                // On an iPad that stands upright it is as wide as there is room for, and everything on it is a little smaller.
                QuestionCard(question: question, vmin: vmin * min(1, room / QuestionCard.width)) { model.answer(question, allow: $0, remember: $1) }
                    .id(question.id).frame(maxHeight: .infinity, alignment: .bottom)
                    .transition(.offset(y: 24 * vmin).combined(with: .opacity))
            }
        }
        .animation(.curve(Tokens.Motion.easeOut, Tokens.Motion.base), value: model.question?.id)
        .animation(.easeOut(duration: Tokens.Motion.base), value: model.showsCodeOverCast)
        .animation(.easeOut(duration: Tokens.Motion.base), value: model.notice)
    }
}

extension SkyWorld {
    @MainActor
    init(_ model: DisplayModel) {
        self.init(
            place: model.settings.place.map { Place(lat: $0.lat, lon: $0.lon) },
            weather: model.weather.map { Weather(code: $0.code, cloud: $0.cloud, windSpeed: $0.windSpeed, windFrom: $0.windFrom) }
        )
        #if DEBUG
        hour = Staging.hour
        #endif
        // Whoever compares two of these asks whether the world has changed, and not whether time has passed.
        if hour == nil { now = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 / 20).rounded(.down) * 20) }
    }
}

#if DEBUG
/// What a test may hold still, so that a picture can be taken twice.
public enum Staging {
    @MainActor public static var hour: Double?
    /// What the card says instead of the address that a test uses.
    @MainActor public static var site: String?
}
#endif

/// The sky and its face, without a display behind them.
public struct HomeView: View {
    let content: FaceContent, scene: SkyScene, isIn: Bool, isAsking: Bool
    let ink: FaceInk

    /// - Parameter isAsking: whether a question stands in front of it, which wants the foot of the screen for itself.
    init(content: FaceContent, scene: SkyScene, ink: FaceInk, isIn: Bool, isAsking: Bool = false) {
        self.content = content
        self.scene = scene
        self.ink = ink
        self.isIn = isIn
        self.isAsking = isAsking
    }

    public var body: some View {
        ZStack {
            SkyView(scene)
            HomeFace(content: content, ink: ink, isIn: isIn, hasFoot: isIn && !isAsking) { pane in scene.panes = isIn ? [pane].compactMap { $0 } : [] }
        }
    }
}

/// Who is about to share, under the same trail and dot that a code has between its groups.
private struct CastLabel: View {
    let name: String, vmin: CGFloat
    var body: some View {
        VStack(spacing: 2.6 * vmin) {
            TrailDash(size: 14 * vmin).scaleEffect(x: 1, y: 0.62).frame(height: 1.6 * vmin).foregroundStyle(Smoke.soft)
            Text(name).mona(Mona(6 * vmin, weight: 600, width: 112, cut: 72)).lineLimit(2).multilineTextAlignment(.center).foregroundStyle(Smoke.ink)
        }
        .frame(maxWidth: 145 * vmin)
    }
}

/// Takes the screen from home to black to the cast and back, one step after another, however quickly they are asked for.
@MainActor @Observable
final class Curtain {
    /// How black it is, whether there is a home screen under it, and whether its face has come in.
    private(set) var black = 1.0
    private(set) var hasHome = false
    private(set) var isFaceIn = false
    private(set) var isBlack = true

    @ObservationIgnored private var shown: Director.Shown?
    @ObservationIgnored private var goal = Director.Shown.home
    @ObservationIgnored private var isMoving = false

    func follow(_ phase: Director.Phase, told: @escaping (Director.Shown) -> Void) {
        goal = phase.wants
        guard !isMoving else { return }
        isMoving = true
        Task {
            while shown != goal {
                // Another cast may begin or end during a step. The step is finished first.
                let from = shown, to = goal
                let next: Director.Shown = to == .home && (from == nil || from == .black) ? .home : to == .cast && from == .black ? .cast : .black
                switch (from, next) {
                case (_, .home): await arrive()
                case (_, .cast):
                    isBlack = false
                    await fade(to: 0, Tokens.Motion.base)
                case (.home, _): await depart()
                case (.cast, _):
                    await fade(to: 1, Tokens.Motion.base)
                    isBlack = true
                default: isBlack = true
                }
                shown = next
                told(next)
            }
            isMoving = false
        }
    }

    private func arrive() async {
        hasHome = true
        // One turn with everything in its place and unseen, so that it can come in from there.
        try? await Task.sleep(for: .milliseconds(60))
        isBlack = false
        isFaceIn = true
        await fade(to: 0, Tokens.Motion.arrive)
    }

    private func depart() async {
        isFaceIn = false
        await fade(to: 1, Tokens.Motion.depart)
        isBlack = true
        // Out of sight and out of work: the sky draws nothing under a cast.
        hasHome = false
    }

    private func fade(to: Double, _ seconds: Double) async {
        withAnimation(.linear(duration: seconds)) { black = to }
        try? await Task.sleep(for: .seconds(seconds))
    }
}
