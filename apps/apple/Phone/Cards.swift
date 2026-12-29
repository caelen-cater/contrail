import ContrailKit
import ContrailLook
import ContrailMedia
import PhotosUI
import SwiftUI

/// What is on the card.
struct CardContent: View {
    let pocket: Pocket, room: Room

    var body: some View {
        let view = pocket.view
        Group {
            switch pocket.page {
            case .main, .code: MainCard(pocket: pocket, view: view, room: room)
            case .scan: ScanCard(pocket: pocket)
            case .address: AddressCard(pocket: pocket)
            case .settings, .name, .site, .displays, .about, .licences: SettingsCard(pocket: pocket)
            }
        }
        .id(key(view)).transition(.opacity.animation(.easeOut(duration: Tokens.Motion.base)))
        .animation(.smooth(duration: 0.36), value: key(view))
    }

    /// What a new card is, in contrast to one that has changed a little.
    private func key(_ view: SendView) -> String {
        guard pocket.page == .main || pocket.page == .code else { return "\(pocket.page)" }
        return switch view.scene {
        case .approve: "approve"
        case .number: "number"
        case .mirror: "mirror"
        case .remote: "remote"
        default: "\(view.scene)"
        }
    }
}

private struct MainCard: View {
    let pocket: Pocket, view: SendView, room: Room

    var body: some View {
        switch view.scene {
        case .home: HomeCard(pocket: pocket, view: view)
        case .finding: EmptyView()
        case .which(let displays): WhichCard(pocket: pocket, view: view, displays: displays)
        case .ready: ReadyCard(pocket: pocket, view: view)
        case .asking, .queue, .sending: WaitingCard(view: view) { pocket.leave() }
        case .approve(let until): AskingCard(pocket: pocket, view: view, until: until, hasNumber: false, room: room)
        case .number(let until): AskingCard(pocket: pocket, view: view, until: until, hasNumber: true, room: room)
        case .replace: ReplaceCard(pocket: pocket, view: view)
        case .mirror(let isHeld): MirrorCard(pocket: pocket, view: view, isHeld: isHeld)
        case .remote(let playing): RemoteCard(pocket: pocket, view: view, playing: playing)
        case .trouble(let failure): TroubleCard(pocket: pocket, view: view, failure: failure)
        }
    }
}

// MARK: Getting to a display

private struct HomeCard: View {
    let pocket: Pocket, view: SendView

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            if view.choices.isEmpty {
                VStack(spacing: 10) {
                    Button("Scan the code") { pocket.page = .scan }.buttonStyle(BroadStyle(.main, icon: .scan))
                    Button("Type the code") { pocket.type() }.buttonStyle(BroadStyle(.quiet, icon: .keys))
                }
                .padding(.horizontal, margin).padding(.top, 20)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(view.choices.prefix(6).enumerated()), id: \.element.id) { i, choice in
                        if i > 0 { Hair().padding(.horizontal, margin) }
                        Button(choice.name) { pocket.open(choice) }.buttonStyle(RowStyle(value: choice.isKnown ? nil : "New"))
                            .accessibilityHint(choice.isKnown ? "" : "Asks for the code that it shows")
                    }
                }
                .padding(.top, 10)
                Tiles {
                    Button("Scan a code") { pocket.page = .scan }.buttonStyle(TileStyle(.scan))
                    Button("Type a code") { pocket.type() }.buttonStyle(TileStyle(.keys))
                    if Pocket.isPad, view.wish == nil { Button("Be a display") { pocket.beDisplay() }.buttonStyle(TileStyle(.display)) }
                }
                .padding(.horizontal, margin).padding(.top, 10)
            }
            if view.isNetworkBlocked { HiddenNote().padding(.horizontal, margin).padding(.top, 18) }
            if view.wish != nil { Button("Cancel") { pocket.leave() }.buttonStyle(BroadStyle(.quiet)).padding(.horizontal, margin).padding(.top, 10) }
            else if Pocket.isPad, view.choices.isEmpty {
                Button("Use this iPad as a display") { pocket.beDisplay() }.buttonStyle(BroadStyle(.quiet, icon: .display)).padding(.horizontal, margin).padding(.top, 10)
            }
        }
        .padding(.bottom, margin)
    }
}

/// Why there are fewer displays than in the room, with the way to change it.
private struct HiddenNote: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(Words.hidden).typed(.small).foregroundStyle(Paper.soft).fixedSize(horizontal: false, vertical: true)
            Button { if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) } } label: {
                HStack(spacing: 5) {
                    Text("Allow it in Settings").typed(Mona(14.5, weight: 620, width: 102))
                    IconView(.next, weight: 2.4).frame(width: 13, height: 13)
                }
                .foregroundStyle(Paper.ink).frame(minHeight: 40).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// More than one display has the code that was typed.
private struct WhichCard: View {
    let pocket: Pocket, view: SendView, displays: [SendView.Choice]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            VStack(spacing: 0) {
                ForEach(Array(displays.enumerated()), id: \.element.id) { i, choice in
                    if i > 0 { Hair().padding(.horizontal, margin) }
                    Button(choice.name) { pocket.choose(choice) }.buttonStyle(RowStyle())
                }
            }
            .padding(.top, 10)
            Button("Cancel") { pocket.leave() }.buttonStyle(BroadStyle(.quiet)).padding(.horizontal, margin).padding(.top, 10)
        }
        .padding(.bottom, margin)
    }
}

/// Something is on its way, and all there is to do is wait.
private struct WaitingCard: View {
    let view: SendView, cancel: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            Way().padding(.horizontal, margin).padding(.top, 20)
            Button("Cancel", action: cancel).buttonStyle(BroadStyle(.quiet)).padding(.horizontal, margin).padding(.top, 20)
        }
        .padding(.bottom, margin)
    }
}

/// The display asks about us. What it shows can be seen here too, so that the two can be matched at a glance.
private struct AskingCard: View {
    let pocket: Pocket, view: SendView, until: Date, hasNumber: Bool, room: Room
    @State private var digits = DigitEntry()
    @Environment(\.dynamicTypeSize) private var type

    /// What the keyboard leaves is not always enough for the picture and the sentence over it, and half a picture is worse than
    /// none. This goes by the screen and not by what is free on it: another layout has another field, which would take the
    /// keyboard away and make room for the first one again.
    private var isPlain: Bool { hasNumber && (room.whole.height < (Pocket.isPad ? 1_100 : type > .large ? 920 : 840) || type.isAccessibilitySize) }
    private var isTight: Bool { hasNumber && !Pocket.isPad && room.whole.height < 870 }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isPlain {
                if room.isLow { Heading(Words.heading(view).title) } else { Heading(view) }
                Digits(digits, line: Paper.track, wrong: Paper.problem, answer: answer).padding(.horizontal, margin).padding(.top, room.isLow ? 6 : 12)
            } else {
                if isTight { Heading(Words.heading(view).title) } else { Heading(view) }
                AskPicture(view: view, sky: pocket.scene.backdrop.map { Color($0) }, until: until, digits: hasNumber ? digits : nil, answer: answer).padding(.horizontal, margin).padding(.top, 18)
                // Over the keyboard of a phone there is no room for it, and the way back is at the top.
                if !hasNumber || Pocket.isPad { Button("Cancel") { pocket.leave() }.buttonStyle(BroadStyle(.quiet)).padding(.horizontal, margin).padding(.top, 14) }
            }
        }
        .padding(.bottom, margin)
        // Nothing that comes after the number is typed.
        .onDisappear { if hasNumber { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) } }
    }

    private func answer(_ number: String) async throws {
        guard let link = pocket.sharing.display else { return }
        try await link.answer(number: number)
    }
}

private struct ReplaceCard: View {
    let pocket: Pocket, view: SendView
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            VStack(spacing: 10) {
                Button("Replace it") { pocket.sharing.replace() }.buttonStyle(BroadStyle(.main, icon: .send))
                Button("Leave it on") { pocket.sharing.dismiss() }.buttonStyle(BroadStyle(.quiet))
            }
            .padding(.horizontal, margin).padding(.top, 20)
        }
        .padding(.bottom, margin)
    }
}

private struct TroubleCard: View {
    let pocket: Pocket, view: SendView, failure: ShareFailure
    @Environment(\.openURL) private var openURL

    var body: some View {
        let remedy = Words.explain(failure, display: view.display, device: view.device).remedy, isAtDisplay = pocket.sharing.display?.ended == nil && pocket.sharing.display != nil
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            VStack(spacing: 10) {
                switch remedy {
                case .typeCode:
                    Button("Scan the code") { away(.scan) }.buttonStyle(BroadStyle(.main, icon: .scan))
                    Button("Type the code") {
                        away(.main)
                        pocket.type()
                    }
                    .buttonStyle(BroadStyle(.quiet, icon: .keys))
                case let remedy?:
                    Button(remedy.label) { act(remedy, isAtDisplay) }.buttonStyle(BroadStyle(.main))
                    if remedy != .somethingElse {
                        Button(isAtDisplay ? "Show something else" : "Use another display") { if isAtDisplay { pocket.sharing.dismiss() } else { pocket.leave() } }.buttonStyle(BroadStyle(.quiet))
                    }
                case nil: Button("Use another display") { pocket.leave() }.buttonStyle(BroadStyle(.quiet))
                }
            }
            .padding(.horizontal, margin).padding(.top, 20)
        }
        .padding(.bottom, margin)
    }

    private func away(_ page: Pocket.Page) {
        pocket.leave()
        pocket.page = page
    }

    private func act(_ remedy: Words.Remedy, _ isAtDisplay: Bool) {
        switch remedy {
        case .openSettings: if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
        case .tryAgain:
            if isAtDisplay { if let tried = pocket.sharing.tried, tried.isLive { pocket.share(tried) } else { pocket.sharing.again() } }
            else if let known = pocket.sender.known.first(where: { $0.id == pocket.sharing.display?.id }) ?? pocket.sender.known.first {
                Task { await pocket.sharing.reach { await $0.open(known) } }
            } else { pocket.leave() }
        default: pocket.sharing.dismiss()
        }
    }
}

// MARK: Choosing what to show

private struct ReadyCard: View {
    let pocket: Pocket, view: SendView

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            VStack(spacing: 10) {
                if view.can(.mirror) { ScreenButton(pocket: pocket) }
                SourceTiles(pocket: pocket, view: view)
            }
            .padding(.horizontal, margin).padding(.top, 20)
        }
        .padding(.bottom, margin)
    }
}

/// "Share this screen". Before iOS 27 the press has to land on a button of the system's, which lies unseen on ours.
private struct ScreenButton: View {
    let pocket: Pocket
    var isTile = false

    var body: some View {
        if pocket.hasScreen {
            button
        } else {
            button.accessibilityHidden(true).overlay { BroadcastButton { pocket.sender.lend() } }
        }
    }

    @ViewBuilder
    private var button: some View {
        if isTile { Button("Screen") { pocket.share(.screen) }.buttonStyle(TileStyle(.send, isSmall: true)) }
        else { Button("Share this screen") { pocket.share(.screen) }.buttonStyle(BroadStyle(.main, icon: .send)) }
    }
}

/// Everything else that can be shown.
private struct SourceTiles: View {
    let pocket: Pocket, view: SendView
    var hasScreen = false
    @State private var photo: PhotosPickerItem?
    @State private var picksFile = false

    var body: some View {
        Tiles {
            if hasScreen, view.can(.mirror) { ScreenButton(pocket: pocket, isTile: true) }
            if view.can(.file) {
                PhotosPicker(selection: $photo, matching: .any(of: [.images, .videos]), preferredItemEncoding: .compatible) { Text("Photo") }.buttonStyle(TileStyle(.photo, isSmall: hasScreen))
                Button("File") { picksFile = true }.buttonStyle(TileStyle(.file, isSmall: hasScreen))
            }
            if view.can(.mirror) { Button("Camera") { pocket.share(.camera) }.buttonStyle(TileStyle(.camera, isSmall: hasScreen)) }
            if view.can(.url) { Button("Link") { pocket.page = .address }.buttonStyle(TileStyle(.link, isSmall: hasScreen)) }
        }
        .onChange(of: photo) { _, picked in
            guard let picked else { return }
            photo = nil
            pocket.show(picked)
        }
        .fileImporter(isPresented: $picksFile, allowedContentTypes: [.movie, .audio, .image]) { if case .success(let file) = $0 { pocket.show(file: file) } }
    }
}

private struct AddressCard: View {
    let pocket: Pocket
    @State private var address = ""
    @State private var isWrong = false
    @FocusState private var isTyping: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading("Play a link", "One that leads straight to a video, a picture or music. Pages with a video in them do not work.")
            TextField("", text: $address).hint("example.org/film.mp4", for: address).typed(Mona(16, weight: 480, isMono: true), most: 1.8)
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.go).focused($isTyping).onSubmit(go)
                .padding(.horizontal, 16).frame(minHeight: 52).background(Paper.tint, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay { if isWrong { RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Paper.problem, lineWidth: 2) } }
                .accessibilityLabel("Address").padding(.horizontal, margin).padding(.top, 18)
            if isWrong {
                Text("That is not a web address. It looks like https://example.org/film.mp4.").typed(Mona(14.5, weight: 560), most: 2.2).foregroundStyle(Paper.problem)
                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, margin).padding(.top, 10)
            }
            HStack(spacing: 10) {
                PasteButton {
                    address = $0.trimmingCharacters(in: .whitespacesAndNewlines)
                    isWrong = false
                }
                .frame(width: 104, height: 50)
                Button("Play it", action: go).buttonStyle(BroadStyle(.main, icon: .play)).disabled(address.isEmpty)
            }
            .padding(.horizontal, margin).padding(.top, 14)
        }
        .padding(.bottom, margin)
        .onChange(of: address) { isWrong = false }
        .onAppear { if !pocket.isStill { isTyping = true } }
    }

    private func go() {
        guard let whole = Address.media(address) else { return isWrong = true }
        pocket.play(address: whole)
    }
}

// MARK: On the display

private struct MirrorCard: View {
    let pocket: Pocket, view: SendView, isHeld: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            Pair {
                Button(view.source == .camera ? "Stop" : "Stop sharing") { pocket.sharing.stop() }.buttonStyle(BroadStyle(.quiet, icon: .stop))
                // What the extension sends can only be stopped from here.
                if !view.isElsewhere {
                    Button(isHeld ? "Go on" : "Pause") { Task { try? await pocket.sharing.display?.setPaused(!isHeld) } }.buttonStyle(BroadStyle(.quiet, icon: isHeld ? .play : .pause))
                }
            }
            .padding(.horizontal, margin).padding(.top, 20)
            if view.source != .camera {
                Text(Words.facts(view)).typed(.small).foregroundStyle(Paper.soft).fixedSize(horizontal: false, vertical: true).padding(.horizontal, margin).padding(.top, 14)
            }
        }
        .padding(.bottom, margin)
    }
}

/// Two buttons beside each other, or under each other where they would not fit.
private struct Pair<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        let layout = type >= .xxLarge ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        layout { content }
    }
}

/// The controls for a film, a song or a picture, whoever put it there.
private struct RemoteCard: View {
    let pocket: Pocket, view: SendView, playing: SendView.Playing
    /// Where a finger has put them. The display takes a moment to follow, and until then they must not jump back.
    @State private var wanted: Int64?
    @State private var level: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading(view)
            if let title = playing.title { Text(title).typed(.strong).lineLimit(2).padding(.horizontal, margin).padding(.top, 16) }
            VStack(spacing: 0) {
                if playing.moves, let length = playing.duration, length > 0 { position(length) }
                if playing.moves { transport.padding(.top, playing.duration == nil ? 18 : 2) }
                if playing.level != nil, !playing.isPicture { volume.padding(.top, playing.moves ? 6 : 12) }
            }
            .padding(.horizontal, margin)
            Button(playing.owner.map { "Stop what \($0) is showing" } ?? "Stop") { pocket.sharing.stop() }.buttonStyle(BroadStyle(.quiet, icon: .stop)).padding(.horizontal, margin).padding(.top, playing.isPicture ? 18 : 10)
            Hair().padding(.horizontal, margin).padding(.top, 18)
            Text(playing.owner == nil ? "Show something else" : "Replace it with yours").typed(.label).foregroundStyle(Paper.soft).padding(.horizontal, margin).padding(.top, 14)
            SourceTiles(pocket: pocket, view: view, hasScreen: true).padding(.horizontal, margin).padding(.top, 10)
        }
        .padding(.bottom, margin)
        .onChange(of: playing) { _, _ in if !isMoving { (wanted, level) = (nil, nil) } }
    }
    @State private var isMoving = false

    private func position(_ length: Int64) -> some View {
        TimelineView(.periodic(from: .now, by: 0.5)) { time in
            let now = wanted ?? playing.position(at: pocket.isStill ? playing.at : time.date)
            VStack(spacing: 0) {
                Track(value: Double(now) / Double(length), label: "Position", said: "\(Words.spoken(now)) of \(Words.spoken(length))") {
                    isMoving = true
                    wanted = Int64($0 * Double(length))
                } done: { value in
                    isMoving = false
                    wanted = Int64(value * Double(length))
                    tell { try await $0.seek(to: Int64(value * Double(length))) }
                }
                .disabled(!playing.isSeekable)
                HStack {
                    Text(Words.time(now, of: length))
                    Spacer()
                    Text(Words.time(length))
                }
                .typed(.small).foregroundStyle(Paper.soft).padding(.top, -8).accessibilityHidden(true)
            }
        }
        .padding(.top, 6)
    }

    private var transport: some View {
        HStack(spacing: 0) {
            if playing.isSeekable { jump(-10_000, "\u{2212}10", "Back 10 seconds") }
            Button { tell { try await $0.setPaused(playing.isRunning) } } label: {
                IconView(playing.isRunning ? .pause : .play).frame(width: 28, height: 28).foregroundStyle(Paper.ground).frame(width: 64, height: 64).background(Paper.ink, in: Circle())
            }
            .buttonStyle(.plain).accessibilityLabel(playing.isRunning ? "Pause" : "Play")
            if playing.isSeekable { jump(10_000, "+10", "On 10 seconds") }
        }
        .frame(maxWidth: .infinity)
    }

    private func jump(_ by: Int64, _ words: String, _ label: String) -> some View {
        Button { tell { try await $0.seek(to: max(0, $0.position() + by)) } } label: { Text(words).typed(.row).frame(width: 96, height: 56).contentShape(Rectangle()) }
            .buttonStyle(.plain).accessibilityLabel(label)
    }

    private var volume: some View {
        HStack(spacing: 12) {
            Button { tell { try await $0.setVolume(isMuted: !playing.isMuted) } } label: { IconView(playing.isMuted ? .muted : .loud).frame(width: 24, height: 24).frame(width: 44, height: 44).contentShape(Rectangle()) }
                .buttonStyle(.plain).padding(.leading, -10).accessibilityLabel(playing.isMuted ? "Sound on" : "Sound off")
            Track(value: playing.isMuted ? 0 : level ?? Double(playing.level ?? 0) / 100, label: "Volume") {
                isMoving = true
                level = $0
            } done: { value in
                isMoving = false
                level = value
                tell { try await $0.setVolume(level: Int((value * 100).rounded()), isMuted: false) }
            }
        }
    }

    private func tell(_ work: @escaping @MainActor (DisplayLink) async throws -> Void) {
        guard let link = pocket.sharing.display else { return }
        Task { try? await work(link) }
    }
}
