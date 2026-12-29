import ContrailKit
import ContrailLook
import ContrailMedia
import ContrailSky
import SwiftUI

/// The whole app: the sky, and on it either the way to a display, written straight on it, or one card low on the screen
/// with everything that happens at one.
struct PocketView: View {
    let pocket: Pocket
    @State private var ink = FaceInk()

    /// Whether what stands on the sky, or on a picture in its place, is light.
    private var isLight: Bool { ink.isNameLight || pocket.camera.isOn || pocket.still != nil || pocket.page == .scan || pocket.stagedBackdrop != nil && pocket.isStill }

    var body: some View {
        if let host = pocket.host {
            DisplayScreen(pocket: pocket, host: host).transition(.opacity)
        } else {
            GeometryReader { box in content(Room(box)) }
                .background { GeometryReader { box in Backdrop(pocket: pocket, room: Room(box)) }.ignoresSafeArea() }
                .onChange(of: BarLook(isLight: isLight, isHidden: false), initial: true) { _, look in pocket.bar = look }
                .onChange(of: pocket.scene.look, initial: true) { _, look in if let look { ink.see(look) } }
                #if DEBUG
                .onChange(of: pocket.stagedScene, initial: true) { _, scene in pocket.drawnScene = scene }
                #endif
                .task {
                    while !Task.isCancelled {
                        pocket.scene.set(SkyWorld(hour: pocket.hour))
                        try? await Task.sleep(for: .seconds(30))
                    }
                }
                .transition(.opacity)
        }
    }

    /// Whether something is written on the sky itself.
    private var isOnSky: Bool { pocket.page == .code || pocket.view.scene == .finding && pocket.page == .main }

    /// Whether the screen has just gone to the display.
    private var isFlying: Bool {
        guard case .mirror(isHeld: false) = pocket.view.scene, pocket.page == .main else { return false }
        return pocket.view.source != .camera
    }

    private func content(_ room: Room) -> some View {
        ZStack(alignment: room.card) {
            Color.clear
            if isFlying { Flight().transition(.opacity) }
            if isOnSky {
                SkyCode(pocket: pocket, room: room, ink: ink).transition(.opacity)
            } else {
                // The card grows out of the edge that it lies at.
                Card(most: room.most) { CardContent(pocket: pocket, room: room) }
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { pocket.card = $0 }
                    .frame(width: room.width).padding(.horizontal, room.edge).padding(.bottom, room.foot).padding(.top, 8)
                    .transition(.offset(y: 40).combined(with: .opacity))
            }
        }
        .overlay(alignment: .top) {
            // On a phone on its side the card stands beside the bar and not under it.
            TopBar(pocket: pocket, isLight: isLight).padding(.leading, room.isWide ? 34 : 20).padding(.top, room.isLow ? 8 : 4)
                .padding(.trailing, room.isWide ? 34 : room.isLow && !isOnSky ? (room.width ?? 0) + room.edge + 14 : 20)
        }
        .animation(.smooth(duration: 0.42), value: isOnSky)
    }
}

/// What the clock and the battery at the top look like.
struct BarLook: Equatable { var isLight = true, isHidden = false }

/// How much room there is, and what goes where in it. A folding phone that is open has as much as a small tablet.
struct Room: Equatable {
    /// What is free, and the whole of the window, which is the same whether there is a keyboard in it or not.
    let size: CGSize, whole: CGSize
    @MainActor
    init(_ box: GeometryProxy) {
        let edges = box.safeAreaInsets
        size = box.size
        whole = CGSize(width: box.size.width + edges.leading + edges.trailing, height: box.size.height + edges.top + edges.bottom)
    }

    var isWide: Bool { whole.width >= 600 && whole.height >= 560 }
    /// A phone on its side.
    var isLow: Bool { whole.height < 480 && whole.width > whole.height }

    var card: Alignment { isWide || isLow ? .bottomTrailing : .bottom }
    var width: CGFloat? { isWide ? 420 : isLow ? min(400, size.width * 0.54) : nil }
    var edge: CGFloat { isWide ? 32 : isLow ? 8 : 12 }
    var foot: CGFloat { isWide ? 32 : isLow ? 8 : 4 }
    /// The most that a card may take. On a phone it stays under the bar at the top.
    var most: CGFloat { size.height - (isLow ? 16 : isWide ? 110 : 64) }
    /// How large a code is on the sky, and how far down.
    var code: CGFloat { isLow ? 44 : min(88, max(46, size.width * 0.125)) }
    var high: CGFloat { isLow ? 56 : isWide ? whole.height * 0.2 : max(76, whole.height * 0.13) }
}

/// What is behind everything: the sky of this hour, or what is being shown.
private struct Backdrop: View {
    let pocket: Pocket, room: Room

    private var hasPicture: Bool { pocket.camera.isOn || pocket.stagedBackdrop != nil && pocket.isStill && pocket.page != .scan }
    /// Where neither the card nor the bar is.
    private var free: EdgeInsets {
        let card = pocket.card, whole = room.whole
        if card.isEmpty { return EdgeInsets() }
        // Across, the card stands beside it. A phone's camera is then at the left edge, as wide as whatever is at the right one.
        if whole.width > whole.height {
            let gap: CGFloat = room.isWide ? 32 : 22
            return EdgeInsets(top: room.isWide ? 84 : 58, leading: max(20, whole.width - card.maxX), bottom: gap, trailing: whole.width - card.minX + gap)
        }
        return EdgeInsets(top: 110, leading: 0, bottom: whole.height - card.minY + (room.isWide ? 32 : 16), trailing: 0)
    }

    var body: some View {
        ZStack {
            SkyView(pocket.scene)
            if let still = pocket.still, pocket.view.source?.isLive != true, pocket.view.display != nil {
                Color.black
                Image(decorative: still.image, scale: 1).resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: .infinity).padding(free).transition(.opacity)
            }
            if pocket.camera.isOn { Color.black.overlay { CameraPreview(pocket.camera) }.transition(.opacity) }
            #if DEBUG
            if let staged = pocket.stagedBackdrop, pocket.isStill { Gallery.backdrop(staged, free) }
            #endif
            if pocket.page == .scan { ScannerView(pocket: pocket).transition(.opacity) }
            if hasPicture {
                // Nobody knows how bright it is behind the clock and the bar.
                LinearGradient(colors: [.black.opacity(0.5), .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: min(190, room.whole.height * 0.3)).frame(maxHeight: .infinity, alignment: .top)
            }
        }
        .animation(.easeInOut(duration: Tokens.Motion.base), value: pocket.still)
        .animation(.easeInOut(duration: Tokens.Motion.base), value: pocket.camera.isOn)
        .animation(.easeInOut(duration: Tokens.Motion.base), value: pocket.page == .scan)
    }
}

/// The mark at the top left, or the display that we are at and the way back.
private struct TopBar: View {
    let pocket: Pocket, isLight: Bool

    var body: some View {
        let view = pocket.view, isStart = pocket.page == .main && view.display == nil && view.scene == .home
        // A picture that comes from here would end with a step back, so there is only the button that says so.
        let isHeld = pocket.page == .main && isSending(view)
        HStack(spacing: 2) {
            if isStart {
                Logo(height: 25)
                Spacer()
                button(.settings, "Settings") { pocket.page = .settings }.padding(.trailing, -10)
            } else {
                if !isHeld { button(.back, "Back", back).padding(.leading, -14) }
                if let name = view.display, pocket.page == .main || pocket.page == .address {
                    Text(name).typed(Mona(17, weight: 600, width: 106), most: 1.4).lineLimit(1).truncationMode(.tail)
                }
                Spacer()
                if isHeld, view.source == .camera, pocket.camera.canTurn { button(.turn, "Turn the camera round") { pocket.camera.turn() }.padding(.trailing, -10) }
            }
        }
        .frame(minHeight: 44)
        .foregroundStyle(Color(isLight ? FaceInk.light : FaceInk.dark))
        .shadow(color: .black.opacity(isLight ? 0.28 : 0), radius: 7)
    }

    private func isSending(_ view: SendView) -> Bool {
        if case .mirror = view.scene { return true }
        if case .remote(let playing) = view.scene { return playing.needsUs }
        return false
    }

    private func back() {
        switch pocket.page {
        case .main: pocket.leave()
        case .code:
            if pocket.sender.isFinding { pocket.sharing.leave() } else { pocket.page = .main }
        case .scan, .address, .settings: pocket.page = .main
        case .name, .site, .displays, .about: pocket.page = .settings
        case .licences: pocket.page = .about
        }
    }

    private func button(_ icon: Icon, _ label: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { IconView(icon, weight: 2.1).frame(width: 25, height: 25).frame(width: 44, height: 44).contentShape(Rectangle()) }
            .buttonStyle(.plain).accessibilityLabel(label)
    }
}

/// How the screen gets to the display: a light crosses the sky once, with its trail behind it.
private struct Flight: View {
    @State private var part: CGFloat = 0
    @State private var isGone = false
    @Environment(\.accessibilityReduceMotion) private var isCalm

    var body: some View {
        ZStack {
            Trail(part: part).stroke(LinearGradient(colors: [.white.opacity(0), .white.opacity(0.9)], startPoint: .bottomLeading, endPoint: .topTrailing), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
            Head(part: part).fill(Tokens.Colour.signal).shadow(color: Tokens.Colour.signal.opacity(0.7), radius: 6)
        }
        .opacity(isGone || isCalm ? 0 : 1).allowsHitTesting(false).accessibilityHidden(true)
        .task {
            try? await Task.sleep(for: .milliseconds(250))
            withAnimation(.timingCurve(0.45, 0, 0.3, 1, duration: 1.5)) { part = 1 }
            try? await Task.sleep(for: .milliseconds(1_450))
            withAnimation(.easeOut(duration: 0.7)) { isGone = true }
        }
    }

    nonisolated private static func way(_ box: CGRect) -> Path {
        Path {
            $0.move(to: CGPoint(x: box.minX - 12, y: box.height * 0.6))
            $0.addQuadCurve(to: CGPoint(x: box.width + 12, y: box.height * 0.1), control: CGPoint(x: box.width * 0.62, y: box.height * 0.5))
        }
    }

    private struct Trail: Shape {
        var part: CGFloat
        var animatableData: CGFloat { get { part } set { part = newValue } }
        func path(in box: CGRect) -> Path { way(box).trimmedPath(from: max(0, part - 0.62), to: max(0.0001, part)) }
    }

    private struct Head: Shape {
        var part: CGFloat
        var animatableData: CGFloat { get { part } set { part = newValue } }
        func path(in box: CGRect) -> Path {
            guard part > 0.001, let at = way(box).trimmedPath(from: 0, to: part).currentPoint else { return Path() }
            return Path(ellipseIn: CGRect(x: at.x - 4.5, y: at.y - 4.5, width: 9, height: 9))
        }
    }
}

/// The way to a display, written on the sky as the landing page writes it: one small label, the code in the display's own
/// type, the line that it stands on, one sentence.
private struct SkyCode: View {
    let pocket: Pocket, room: Room, ink: FaceInk
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let isBusy = pocket.view.scene == .finding, code = pocket.code, hasCode = pocket.page == .code
        VStack(alignment: .leading, spacing: 0) {
            Text(isBusy ? "Finding the display" : "Enter the code on your display").typed(Mona(17, weight: 560, width: 101), most: 1.7).padding(.bottom, hasCode ? 4 : 20)
                .fixedSize(horizontal: false, vertical: true)
            if hasCode {
                HStack(spacing: 14) {
                    CodeLine(code.code, size: room.code, ink: colour, isBusy: isBusy, takesKeys: !pocket.isStill) { raw in
                        code.edit(raw, link: { pocket.open(link: $0) }, whole: { pocket.send(code: $0) })
                    } go: { if code.canGo { pocket.send(code: code.code) } }
                    if code.canGo, !isBusy {
                        Button { pocket.send(code: code.code) } label: {
                            IconView(.go, weight: 2.2).frame(width: 25, height: 25).foregroundStyle(Tokens.Colour.textOnSignal).frame(width: 54, height: 54).background(Tokens.Colour.signal, in: Circle())
                        }
                        .buttonStyle(.plain).accessibilityLabel("Go to the display").transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                }
                .animation(.smooth(duration: Tokens.Motion.base), value: code.canGo)
            } else { Way(line: colour.opacity(0.34)) }
            Text(words(isBusy)).typed(Mona(15.5, weight: code.problem == nil || isBusy ? 480 : 580), most: 2).fixedSize(horizontal: false, vertical: true).padding(.top, 14)
                .accessibilityAddTraits(.updatesFrequently)
        }
        .foregroundStyle(colour).shadow(color: .black.opacity(ink.isNameLight ? 0.24 : 0), radius: 9)
        .frame(maxWidth: room.isWide ? max(460, room.code * 6.6) : room.isLow ? room.size.width * 0.72 : .infinity, alignment: .leading)
        .padding(.horizontal, room.isWide ? 34 : 24).padding(.top, room.high)
        .background {
            // A breath of the sky's own dark, or of its light, for the cloud that drifts under the words.
            LinearGradient(stops: [.init(color: shade.opacity(0.1), location: 0), .init(color: shade.opacity(0.24), location: 0.68), .init(color: shade.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                .padding(.bottom, -150).padding(.trailing, -room.whole.width).ignoresSafeArea().allowsHitTesting(false)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var shade: Color { ink.isNameLight ? Color(Tokens.Sheet.skyShade) : .white }

    private var colour: Color { Color(ink.isNameLight ? FaceInk.light : FaceInk.dark) }

    private func words(_ isBusy: Bool) -> String {
        if isBusy { return "This takes a moment." }
        let site = pocket.view.site
        return pocket.code.problem ?? (site.isEmpty ? "It looks like K7 4M9X." : "It looks like K7 4M9X. The display shows it next to \(site).")
    }
}

/// The card: as high as what is on it, up to the room that there is.
struct Card<Content: View>: View {
    let most: CGFloat
    @ViewBuilder let content: Content
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            content.frame(maxWidth: .infinity, alignment: .leading).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize).scrollIndicators(height > most ? .automatic : .hidden).scrollIndicatorsFlash(trigger: height > most)
        .frame(height: min(most, height)).foregroundStyle(Paper.ink).tint(Paper.ink).paper()
        .opacity(height > 0 ? 1 : 0).animation(.smooth(duration: 0.36), value: height)
    }
}
