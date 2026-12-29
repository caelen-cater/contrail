import ContrailKit
import ContrailLook
import ContrailMedia
import SwiftUI

/// This device as a display: the home screen with its code, and whatever is cast to it. A touch brings out two buttons, to
/// change it and to stop.
struct DisplayScreen: View {
    let pocket: Pocket, host: DisplayHost
    @State private var hasButtons = false
    @State private var settings: DisplaySettingsCard.Page?
    @State private var rest: Task<Void, Never>?

    var body: some View {
        GeometryReader { box in
            DisplayStage(host.model, sky: pocket.displaySky) { PlayerSurface(pocket.player) }.environment(\.displayInset, box.safeAreaInsets.top)
        }
            .contentShape(Rectangle())
            .onTapGesture(perform: touch)
            .overlay(alignment: .topTrailing) {
                if hasButtons, settings == nil, host.model.question == nil {
                    HStack(spacing: 12) {
                        if host.model.cast == nil { round(.settings, "Settings") { settings = .main } } else { round(.stop, "Stop the cast") { host.model.endCast() } }
                        round(.close, "Stop being a display") { pocket.stopBeingDisplay() }
                    }
                    .padding(18).transition(.opacity)
                }
            }
            .overlay {
                if let page = settings {
                    GeometryReader { box in
                        let room = Room(box)
                        ZStack(alignment: room.card) {
                            Color.black.opacity(0.28).ignoresSafeArea().contentShape(Rectangle()).onTapGesture { settings = nil }.accessibilityHidden(true)
                            Card(most: room.most) { DisplaySettingsCard(model: host.model, page: page) { settings = $0 } }
                                .frame(width: room.width).padding(.horizontal, room.edge).padding(.bottom, room.foot)
                                .transition(.offset(y: 40).combined(with: .opacity))
                        }
                    }
                    .transition(.opacity)
                }
            }
            .animation(.easeOut(duration: Tokens.Motion.base), value: hasButtons).animation(.smooth(duration: 0.36), value: settings == nil)
            .persistentSystemOverlays(hasButtons ? .automatic : .hidden)
            .onAppear {
                pocket.bar = BarLook(isHidden: true)
                if pocket.showsSettings { settings = .main }
            }
            // Whoever is asked something is asked it in front of everything else.
            .onChange(of: host.model.question == nil) { _, isQuiet in if !isQuiet { settings = nil } }
            .onAppear(perform: touch)
    }

    private func touch() {
        host.model.input()
        hasButtons = true
        rest?.cancel()
        rest = Task {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { hasButtons = false }
        }
    }

    private func round(_ icon: Icon, _ label: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { IconView(icon, weight: 2.1).frame(width: 22, height: 22).foregroundStyle(.white).frame(width: 48, height: 48).smokedGlass(radius: 24, vmin: 5).contentShape(Circle()) }
            .buttonStyle(.plain).accessibilityLabel(label)
    }
}

/// What the owner of a display can change.
struct DisplaySettingsCard: View {
    enum Page: Equatable { case main, name, place, devices }
    let model: DisplayModel, page: Page
    /// Goes to another page, or closes.
    let go: (Page?) -> Void
    @State private var towns: [Town]?
    @State private var isLooking = false
    @State private var typed = ""
    @FocusState private var isTyping: Bool

    var body: some View {
        let settings = model.settings
        VStack(alignment: .leading, spacing: 0) {
            switch page {
            case .main:
                Heading("This display")
                rows {
                    row("Name", model.name) { go(.name) }
                    row("Who may share", ["ask": "Ask each time", "open": "Anyone with the code", "known": "Devices it knows"][settings.approval.rawValue]!) { model.change { $0.approval = $0.approval.following } }
                    row("Devices", model.devices.isEmpty ? "None yet" : "\(model.devices.count)") { if !model.devices.isEmpty { go(.devices) } }
                    row("Place", settings.place.map { $0.name.isEmpty ? "\($0.lat), \($0.lon)" : $0.name } ?? "Not set") { go(.place) }
                    row("Weather", settings.place == nil ? "Needs a place" : settings.weather.rawValue.capitalized) { model.change { $0.weather = $0.weather.following } }
                    row("Sky", settings.view.title) { model.change { $0.view = $0.view.following } }
                    row("Clock", settings.showsClock ? "On" : "Off") { model.change { $0.showsClock.toggle() } }
                    row("Date", settings.showsDate ? "On" : "Off") { model.change { $0.showsDate.toggle() } }
                    row("Card with the code", settings.card.rawValue.capitalized) { model.change { $0.card = $0.card.following } }
                    row("New code", nil, isLast: true) {
                        model.newCode()
                        go(nil)
                    }
                }
            case .name:
                Heading("Name", "People see this when they choose where to share.")
                field("Name", model.name) { name in
                    model.change { $0.name = name }
                    go(.main)
                }
            case .place:
                Heading("Where is this display?", "A town. Its name goes to Open-Meteo, and then its position, for the weather. Nothing else does.")
                field("Town", "Chicago") { look($0) }
                if let towns, !towns.isEmpty {
                    rows { ForEach(towns) { town in row(town.place.name, town.region, isLast: town.id == towns.last?.id) {
                        model.change { $0.place = town.place }
                        go(.main)
                    } } }
                } else if isLooking || towns != nil {
                    Text(isLooking ? "Looking." : "No town of that name. Check the spelling, or name a larger one nearby.").typed(.body).foregroundStyle(Paper.soft)
                        .fixedSize(horizontal: false, vertical: true).padding(.horizontal, margin).padding(.bottom, 10)
                }
            case .devices:
                Heading("Devices", "They come back without a question.")
                rows { ForEach(model.devices) { device in row(device.name, "Forget", isLast: device.id == model.devices.last?.id) {
                    model.forget(device)
                    if model.devices.isEmpty { go(.main) }
                } } }
            }
        }
        .padding(.bottom, 12)
    }

    private func look(_ text: String) {
        if text.isEmpty {
            model.change { $0.place = nil }
            return go(.main)
        }
        (towns, isLooking) = (nil, true)
        Task {
            towns = await Town.named(text) ?? []
            isLooking = false
        }
    }

    private func rows(@ViewBuilder _ content: () -> some View) -> some View { VStack(spacing: 0, content: content).padding(.top, 10) }

    private func row(_ name: String, _ value: String?, isLast: Bool = false, _ act: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            Button(name, action: act).buttonStyle(RowStyle(value: value, end: nil))
            if !isLast { Hair().padding(.horizontal, margin) }
        }
    }

    private func field(_ label: String, _ hint: String, _ take: @escaping (String) -> Void) -> some View {
        TextField("", text: $typed).hint(hint, for: typed).typed(Mona(16.5, weight: 500), most: 1.8).focused($isTyping).submitLabel(.done)
            .onSubmit { take(typed.trimmingCharacters(in: .whitespacesAndNewlines)) }.autocorrectionDisabled()
            .padding(.horizontal, 16).frame(minHeight: 52).background(Paper.tint, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .accessibilityLabel(label).padding(.horizontal, margin).padding(.top, 18).padding(.bottom, 12).onAppear { isTyping = true }
    }
}

private extension CaseIterable where Self: Equatable, AllCases.Index == Int {
    var following: Self {
        let all = Self.allCases, at = all.firstIndex(of: self)!
        return all[(at + 1) % all.count]
    }
}
