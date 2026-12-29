import ContrailKit
import ContrailLook
import ContrailSky
import SwiftUI

/// What opens from the menu bar: which display, what to show on it, and how it goes.
struct SharePanel: View {
    let desk: Desk
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss

    private static let width: CGFloat = 340

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            DisplayPicture(desk: desk).frame(height: 132).padding(.bottom, 18)
            Group {
                if let failure = desk.trouble ?? desk.sender.failure { Trouble(desk: desk, failure: desk.sender.why(failure)) }
                else if desk.sender.isFinding { Finding(desk: desk) }
                else if !desk.sender.several.isEmpty { Which(desk: desk) }
                else if let link = desk.display {
                    if let failure = link.ended { Trouble(desk: desk, failure: desk.sender.why(failure)) } else { Showing(desk: desk, link: link) }
                } else { Choosing(desk: desk) }
            }
            .padding(.horizontal, 20)
            Hair().padding(.top, 20)
            foot.padding(.horizontal, 12).padding(.vertical, 8)
        }
        .frame(width: Self.width).background(Paper.ground).foregroundStyle(Paper.ink)
        .tint(Tokens.Colour.signal)
        // The system asks about the network the first time, and here somebody can see what it is for.
        .onAppear { desk.look() }
    }

    private var foot: some View {
        HStack(spacing: 2) {
            Button(desk.host == nil ? "Use this Mac as a display" : "Stop being a display") {
                if desk.host == nil {
                    openWindow(id: DisplayWindow.id)
                    NSApp.activate()
                } else { NSApp.windows.first { $0.identifier?.rawValue.hasPrefix(DisplayWindow.id) == true }?.close() }
                dismiss()
            }
            .buttonStyle(QuietStyle())
            Spacer()
            SettingsLink { IconView(.settings).frame(width: 17, height: 17) }.buttonStyle(QuietStyle()).help("Settings")
                .simultaneousGesture(TapGesture().onEnded { NSApp.activate() })
            Button { NSApp.terminate(nil) } label: { IconView(.power).frame(width: 16, height: 16) }.buttonStyle(QuietStyle()).help("Quit Contrail")
        }
    }
}

/// A small picture of the display, so that the two can be matched at a glance: its sky, its name, and what is on it.
private struct DisplayPicture: View {
    let desk: Desk
    @State private var scene = SkyScene()

    private var isShowing: Bool { desk.display?.status?.session != nil }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            SkyView(scene)
            // The display is dark now, and so is its picture. What goes there from this Mac can be seen here.
            if isShowing { Tokens.Colour.ink.opacity(0.78).transition(.opacity) }
            if desk.display?.mine?.mode == .mirror {
                TimelineView(.periodic(from: .now, by: 0.5)) { _ in
                    if let picture = desk.share.feed.picture() {
                        Color.clear.overlay { Image(decorative: picture, scale: 1).resizable().interpolation(.high).scaledToFill() }.clipped()
                    }
                }
                .overlay { LinearGradient(colors: [.black.opacity(0), .black.opacity(0.6)], startPoint: .center, endPoint: .bottom) }
                .transition(.opacity)
            }
            LinearGradient(colors: [.black.opacity(0.4), .black.opacity(0)], startPoint: .top, endPoint: .center)
            VStack(alignment: .leading) {
                HStack(spacing: 7) {
                    if let name = desk.display?.name { Text(name).mona(Mona(13, weight: 600, width: 106)).lineLimit(1) } else {
                        ContrailMark([.white]).frame(width: 15, height: 15)
                        Text("Contrail").mona(Mona(13, weight: 600, width: 106))
                    }
                    Spacer()
                    if desk.display != nil {
                        Button { desk.leave() } label: { IconView(.close, weight: 2.6).frame(width: 11, height: 11).frame(width: 20, height: 20).background(.black.opacity(0.28), in: Circle()) }
                            .buttonStyle(.plain).help("Leave this display").accessibilityLabel("Leave this display")
                    }
                }
                Spacer()
                if let what { Text(what).mona(Mona(17, weight: 600, width: 106, cut: 44)).lineLimit(1).shadow(color: .black.opacity(0.3), radius: 6) }
            }
            .foregroundStyle(.white).padding(.horizontal, 20).padding(.vertical, 16)
        }
        .clipped().animation(.easeInOut(duration: Tokens.Motion.base), value: isShowing)
        .task {
            while !Task.isCancelled {
                scene.set(SkyWorld())
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    private var what: String? {
        guard let link = desk.display, let session = link.status?.session else { return nil }
        if link.mine?.mode == .mirror { return desk.share.what ?? "Your screen" }
        if let title = link.status?.media?.title { return title }
        return link.mine == nil && session.ownerName != desk.sender.name ? "\(session.ownerName) is sharing" : nil
    }
}

// MARK: Scenes

private struct Heading: View {
    let title: String, words: String
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).mona(Mona(20, weight: 640, width: 106, cut: 44)).fixedSize(horizontal: false, vertical: true)
            if !words.isEmpty { Text(words).mona(Mona(13)).foregroundStyle(Paper.soft).lineSpacing(2).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Which display: its code, or one from before.
private struct Choosing: View {
    let desk: Desk
    @State private var code = ""
    @State private var length: Int?
    @FocusState private var isTyping: Bool

    private var others: [KnownDisplay] { Array(desk.sender.known.prefix(5)) }
    private var strangers: [DiscoveredReceiver] { desk.sender.nearby.filter { $0.compatible && !desk.sender.isKnown($0) }.prefix(4).map { $0 } }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: "Type the code on the display", words: "It is next to \(desk.sender.siteName), in two groups.")
            HStack(spacing: 8) {
                TextField("", text: $code).textFieldStyle(.plain).hint("K7 4M9X", for: code, strength: 0.34).mona(Mona(26, weight: 600, width: 108, cut: 72, spacing: 0.04)).autocorrectionDisabled()
                    .focused($isTyping).onSubmit(go).padding(.horizontal, 14).frame(height: 52)
                    .background(Paper.tint, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(isTyping ? Paper.ink : .clear, lineWidth: 2) }
                    .accessibilityLabel("Code on the display")
                    .onChange(of: code) { _, now in tidy(now) }
            }
            if !others.isEmpty { PanelList("Your displays") { ForEach(others) { known in PanelRow(known.name, isHere: desk.sender.nearby.contains { $0.receiver == known.id }) { desk.open(known) } } } }
            if !strangers.isEmpty {
                PanelList("On this network") {
                    // Being on the same network is no permission: the code on the screen is.
                    ForEach(strangers, id: \.receiver) { found in PanelRow(found.name, isHere: true) { isTyping = true } }
                }
            }
            if desk.sender.isNetworkBlocked {
                VStack(alignment: .leading, spacing: 5) {
                    Text(Words.hidden).mona(Mona(12)).foregroundStyle(Paper.soft).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                    Button("Allow it in System Settings") { Words.Remedy.openNetworkSettings.openSettings() }.buttonStyle(QuietStyle()).padding(.leading, -8)
                }
            }
        }
        .task { length = await desk.sender.codeLength() }
        .onAppear { isTyping = true }
    }

    /// Capitals in two groups, as the display shows them. A code that is complete needs no button.
    private func tidy(_ typed: String) {
        if typed.contains("/") { return desk.open(link: typed) }
        let letters = String(typed.uppercased().filter { $0.isLetter || $0.isNumber }.prefix(16)), first = max(2, (length ?? 6) - 4)
        let shown = letters.count > first ? "\(letters.prefix(first)) \(letters.dropFirst(first))" : letters
        if shown != code { code = shown }
        if letters.count == length { go() }
    }

    private func go() {
        guard code.count > 5 else { return }
        desk.open(code: code)
        code = ""
    }

}

private struct PanelList<Rows: View>: View {
    let title: String, rows: Rows
    init(_ title: String, @ViewBuilder _ rows: () -> Rows) { (self.title, self.rows) = (title, rows()) }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).mona(Mona(12, weight: 560, width: 104)).foregroundStyle(Paper.soft).padding(.bottom, 3)
            rows
        }
    }
}

private struct PanelRow: View {
    let name: String, isHere: Bool, act: () -> Void
    init(_ name: String, isHere: Bool, _ act: @escaping () -> Void) { (self.name, self.isHere, self.act) = (name, isHere, act) }
    var body: some View {
        Button(action: act) {
            HStack(spacing: 10) {
                Circle().fill(isHere ? Tokens.Colour.signal : Paper.line).frame(width: 7, height: 7)
                Text(name).mona(Mona(14, weight: 560, width: 102)).lineLimit(1)
                Spacer()
                IconView(.next, weight: 2.2).frame(width: 14, height: 14).foregroundStyle(Paper.soft)
            }
            .padding(.horizontal, 10).frame(height: 34)
        }
        .buttonStyle(RowStyle()).padding(.horizontal, -10)
    }
}

/// More than one display has the code that was typed.
private struct Which: View {
    let desk: Desk
    var body: some View {
        let displays = desk.sender.several, said = Words.heading(.which(displays))
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: said.title, words: said.body)
            VStack(spacing: 2) { ForEach(displays) { choice in PanelRow(choice.name, isHere: choice.isHere) { desk.choose(choice) } } }
            Button("Cancel") { desk.leave() }.buttonStyle(WideStyle(.quiet))
        }
    }
}

private struct Finding: View {
    let desk: Desk
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: "Finding the display", words: "This takes a moment.")
            Button("Cancel") { desk.leave() }.buttonStyle(WideStyle(.quiet))
        }
    }
}

/// What to show, and the controls for what is on.
private struct Showing: View {
    let desk: Desk, link: DisplayLink

    var body: some View {
        let tv = link.name ?? "the display"
        switch link.approval {
        case .waiting: wait("Asking \(tv)", "This takes a moment.")
        case .queued: wait("Waiting for \(tv)", "It asks about one person at a time. Yours comes up by itself.")
        case .asking(number: false, _): wait("Say yes on \(tv)", "It is asking about \(desk.sender.name). Use its remote or touch the screen.")
        case .asking(number: true, _): NumberEntry(desk: desk, link: link, display: tv)
        case .accepted:
            if desk.isStarting { wait("Putting it on \(tv)", "This takes a moment.") }
            else if link.mine?.mode == .mirror { mirror(tv) }
            else if let session = link.status?.session { RemoteControl(desk: desk, link: link, display: tv, owner: link.mine == nil ? session.ownerName : nil) }
            else {
                VStack(alignment: .leading, spacing: 16) {
                    Heading(title: "Share to \(tv)", words: "Nothing is shown until you choose something.")
                    Sources(desk: desk, link: link)
                }
            }
        }
    }

    private func wait(_ title: String, _ words: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: title, words: words)
            Button("Cancel") { desk.leave() }.buttonStyle(WideStyle(.quiet))
        }
    }

    private func mirror(_ tv: String) -> some View {
        let isHeld = link.mine?.isHeld == true
        return VStack(alignment: .leading, spacing: 16) {
            Heading(
                title: isHeld ? "Paused on \(tv)" : "\(desk.share.what ?? "Your screen") is on \(tv)",
                words: isHeld ? "It keeps the last picture. Nobody sees what you do now." : "\(link.capabilities?.audio.contains("opus") == false ? "Sound stays on this Mac." : "Sound plays there too. Mute this Mac to hear it only there.") Netflix, Disney+ and other protected video stays black."
            )
            HStack(spacing: 8) {
                Button("Stop sharing") { desk.stop() }.buttonStyle(WideStyle(.quiet, icon: .stop))
                Button(isHeld ? "Go on" : "Pause") { Task { try? await link.setPaused(!isHeld) } }.buttonStyle(WideStyle(.quiet, icon: isHeld ? .play : .pause))
            }
        }
    }
}

private struct Sources: View {
    let desk: Desk, link: DisplayLink
    @State private var address = ""
    @State private var asksAddress = false
    @FocusState private var isTyping: Bool

    private func can(_ mode: CastMode) -> Bool { link.capabilities?.modes.contains(mode) != false }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if can(.mirror) {
                Button("Share this screen") { desk.shareScreen() }.buttonStyle(WideStyle(.main, icon: .send))
            }
            if asksAddress {
                TextField("", text: $address).textFieldStyle(.plain).hint("https://example.org/film.mp4", for: address)
                    .mona(Mona(13, weight: 500, isMono: true)).focused($isTyping).onSubmit { desk.play(address: address) }
                    .padding(.horizontal, 12).frame(height: 40).background(Paper.tint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Paper.ink, lineWidth: 2) }
                Text("One that leads straight to a video, a picture or music. Pages with a video in them do not work.").mona(Mona(12)).foregroundStyle(Paper.soft)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    Button("Cancel") { asksAddress = false }.buttonStyle(WideStyle(.quiet))
                    Button("Play") { desk.play(address: address) }.buttonStyle(WideStyle(.main)).disabled(address.isEmpty)
                }
            } else {
                HStack(spacing: 8) {
                    if can(.url) {
                        Button("Link") {
                            // Whoever has just copied an address wants that one.
                            if let copied = NSPasteboard.general.string(forType: .string), copied.hasPrefix("http"), !copied.contains("\n") { address = copied }
                            asksAddress = true
                            isTyping = true
                        }.buttonStyle(WideStyle(.quiet, icon: .link))
                    }
                    if can(.file) { Button("File") { desk.chooseFile() }.buttonStyle(WideStyle(.quiet, icon: .photo)) }
                }
            }
        }
    }
}

private struct NumberEntry: View {
    let desk: Desk, link: DisplayLink, display: String
    @State private var number = ""
    @State private var isWrong = false
    @FocusState private var isTyping: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: "Type the number \(display) shows", words: isWrong ? "That is not the number. Look at \(display) again." : "Two digits, for \(desk.sender.name).")
            TextField("", text: $number).textFieldStyle(.plain).multilineTextAlignment(.center).hint("00", for: number, alignment: .center, strength: 0.34).mona(Mona(44, weight: 640, width: 112, cut: 100, spacing: 0.08))
                .focused($isTyping).frame(height: 72).background(Paper.tint, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(isWrong ? Paper.problem : Paper.ink, lineWidth: 2) }
                .onChange(of: number) { _, now in
                    let digits = String(now.filter(\.isNumber).prefix(2))
                    if digits != now { number = digits }
                    guard digits.count == 2 else { return }
                    Task {
                        do { try await link.answer(number: digits) } catch {
                            isWrong = true
                            number = ""
                        }
                    }
                }
                .accessibilityLabel("Number on the display")
            Button("Cancel") { desk.leave() }.buttonStyle(WideStyle(.quiet))
        }
        .onAppear { isTyping = true }
    }
}

/// The controls for a film, whoever put it there.
private struct RemoteControl: View {
    let desk: Desk, link: DisplayLink, display: String
    /// Who is showing it, when that is not us.
    let owner: String?
    @State private var dragged: Double?
    @State private var volume: Double?

    var body: some View {
        let status = link.status, media = status?.media, isPicture = media?.mime?.hasPrefix("image/") == true
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: title(status?.state, isPicture), words: owner == nil ? (link.mine?.mode == .file ? "Keep Contrail open. The file comes from here." : "You can leave. It goes on without this Mac.") : "You can control it from here too.")
            if let media, !isPicture, status?.session?.mode != .mirror {
                if let length = media.duration, length > 0 {
                    TimelineView(.periodic(from: .now, by: 0.5)) { line in
                        let position = dragged ?? Double(link.position(at: line.date))
                        VStack(spacing: 5) {
                            Track(value: position / Double(length), label: "Position") { dragged = $0 * Double(length) } done: { value in
                                run { try await $0.seek(to: Int64(value * Double(length))) }
                                Task {
                                    try? await Task.sleep(for: .milliseconds(700))
                                    dragged = nil
                                }
                            }
                            .disabled(!media.seekable)
                            HStack {
                                Text(Words.time(Int64(position), of: length))
                                Spacer()
                                Text(Words.time(length))
                            }
                            .mona(Mona(12, weight: 500)).monospacedDigit().foregroundStyle(Paper.soft)
                        }
                    }
                }
                HStack(spacing: 26) {
                    Spacer()
                    if media.seekable { jump("\u{2212}10", "Back 10 seconds") { try await $0.seek(to: $0.position() - 10_000) } }
                    Button { run { try await $0.setPaused($0.status?.state != .paused) } } label: {
                        IconView(status?.state == .paused ? .play : .pause).frame(width: 24, height: 24).foregroundStyle(Paper.ground)
                            .frame(width: 54, height: 54).background(Paper.ink, in: Circle())
                    }
                    .buttonStyle(.plain).accessibilityLabel(status?.state == .paused ? "Play" : "Pause")
                    if media.seekable { jump("+10", "On 10 seconds") { try await $0.seek(to: $0.position() + 10_000) } }
                    Spacer()
                }
            }
            if link.capabilities?.volume == true, let level = status?.volume, !isPicture {
                HStack(spacing: 12) {
                    Button { run { try await $0.setVolume(isMuted: !level.muted) } } label: { IconView(level.muted ? .muted : .loud).frame(width: 20, height: 20) }
                        .buttonStyle(.plain).accessibilityLabel(level.muted ? "Sound on" : "Sound off")
                    Track(value: level.muted ? 0 : volume ?? Double(level.level) / 100, label: "Volume") { volume = $0 } done: { value in
                        run { try await $0.setVolume(level: Int((value * 100).rounded()), isMuted: false) }
                        Task {
                            try? await Task.sleep(for: .milliseconds(700))
                            volume = nil
                        }
                    }
                }
            }
            Button("Stop") { desk.stop() }.buttonStyle(WideStyle(.quiet, icon: .stop))
        }
    }

    private func title(_ state: PlaybackState?, _ isPicture: Bool) -> String {
        if let owner { return "\(owner) is showing something on \(display)" }
        return switch state {
        case .playing: isPicture ? "Showing on \(display)" : "Playing on \(display)"
        case .paused: "Paused on \(display)"
        case .ended: "Finished on \(display)"
        case .error: "Stopped on \(display)"
        default: "Loading on \(display)"
        }
    }

    private func run(_ work: @escaping @MainActor (DisplayLink) async throws -> Void) { Task { try? await work(link) } }
    private func jump(_ words: String, _ label: String, _ work: @escaping @MainActor (DisplayLink) async throws -> Void) -> some View {
        Button { run(work) } label: { Text(words).mona(Mona(14.5, weight: 560)).frame(width: 44, height: 34).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel(label)
    }
}

private struct Trouble: View {
    let desk: Desk, failure: ShareFailure

    var body: some View {
        let said = Words.explain(failure, display: desk.display?.name, device: "Mac")
        VStack(alignment: .leading, spacing: 16) {
            Heading(title: said.title, words: said.body)
            if let remedy = said.remedy {
                Button(remedy.label) { act(remedy) }.buttonStyle(WideStyle(.main))
            }
            if said.remedy != .typeCode, failure.reason != .outOfDate || desk.display != nil {
                Button(desk.display?.ended == nil && desk.display != nil ? "Not now" : "Use another display") {
                    if desk.display?.ended == nil, desk.display != nil { desk.dismiss() } else { desk.leave() }
                }
                .buttonStyle(WideStyle(.quiet))
            }
        }
    }

    private func act(_ remedy: Words.Remedy) {
        switch remedy {
        case .typeCode: desk.leave()
        case .replace: desk.replace()
        case .somethingElse: desk.dismiss()
        case .openPrivacySettings, .openNetworkSettings, .openSettings: remedy.openSettings()
        case .tryAgain:
            if desk.display?.ended == nil, desk.display != nil { desk.dismiss() }
            else if let known = desk.sender.known.first(where: { $0.id == desk.display?.id }) ?? desk.sender.known.first { desk.open(known) }
            else { desk.leave() }
        }
    }
}

private extension Words.Remedy {
    /// The page of the system's settings that this is about. No link leads to the one for the network (scripts/try-mac.sh asks), so
    /// that opens the page before it, and the words over the button say where to go from there.
    func openSettings() {
        let page = self == .openNetworkSettings ? "" : "?Privacy_ScreenCapture"
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security\(page)") { NSWorkspace.shared.open(url) }
    }
}

// MARK: Controls

/// The wide buttons: one teal one at most, and quiet ones. They are the web page's, in the size of a Mac.
struct WideStyle: ButtonStyle {
    enum Kind { case main, quiet }
    let kind: Kind, icon: Icon?
    init(_ kind: Kind, icon: Icon? = nil) {
        self.kind = kind
        self.icon = icon
    }

    func makeBody(configuration: Configuration) -> some View { Wide(configuration: configuration, kind: kind, icon: icon) }

    private struct Wide: View {
        let configuration: Configuration, kind: Kind, icon: Icon?
        @Environment(\.isEnabled) private var isEnabled
        @State private var isOver = false

        var body: some View {
            let isMain = kind == .main, side: CGFloat = icon == .stop ? 13 : isMain ? 19 : 17
            HStack(spacing: 8) {
                if let icon { IconView(icon).frame(width: side, height: side).foregroundStyle(icon == .stop ? Paper.problem : isMain ? Tokens.Colour.textOnSignal : Paper.ink) }
                configuration.label.mona(Mona(isMain ? 15 : 13.5, weight: isMain ? 600 : 560, width: 101))
            }
            .foregroundStyle(isMain ? Tokens.Colour.textOnSignal : Paper.ink)
            .frame(maxWidth: .infinity).frame(height: isMain ? 42 : 36)
            .background(isMain ? Tokens.Colour.signal : configuration.isPressed || isOver ? Paper.press : Paper.tint, in: Capsule())
            .brightness(isMain ? configuration.isPressed ? -0.06 : isOver ? 0.03 : 0 : 0).opacity(isEnabled ? 1 : 0.45)
            .contentShape(Capsule()).onHover { isOver = $0 }.animation(.easeOut(duration: Tokens.Motion.quick), value: isOver)
        }
    }
}

private struct RowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Row(configuration: configuration) }
    private struct Row: View {
        let configuration: Configuration
        @State private var isOver = false
        var body: some View {
            configuration.label.contentShape(Rectangle())
                .background(isOver || configuration.isPressed ? Paper.tint : .clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous)).onHover { isOver = $0 }
        }
    }
}

private struct QuietStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Quiet(configuration: configuration) }
    private struct Quiet: View {
        let configuration: Configuration
        @State private var isOver = false
        var body: some View {
            configuration.label.mona(Mona(12.5, weight: 540, width: 102)).foregroundStyle(isOver ? Paper.ink : Paper.soft).padding(.horizontal, 8).frame(height: 28)
                .contentShape(Rectangle()).background(isOver ? Paper.tint : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous)).onHover { isOver = $0 }
        }
    }
}
