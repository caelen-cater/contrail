import ContrailKit
import ContrailLook
import SwiftUI

/// The settings of the display: a pane of smoked glass at the right, in front of the sky that it changes.
struct SettingsPanel: View {
    let model: DisplayModel
    let close: () -> Void

    private enum Page: Equatable { case main, devices, places, licences, texts }
    private enum Field: String, Identifiable { case name = "Name of this display", site = "Site for typing the code", place = "Where is this display?"; var id: String { rawValue } }

    @State private var page = Page.main
    @State private var field: Field?
    @State private var typed = ""
    @State private var towns: [Town]?
    @State private var isLooking = false
    @FocusState private var focus: String?

    var body: some View {
        GeometryReader { box in
            let vmin = min(box.size.width, box.size.height) / 100
            HStack {
                Spacer()
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).mona(Mona(5 * vmin, weight: 640, width: 108, cut: 72)).lineLimit(1).foregroundStyle(Panel.ink).padding(.bottom, 3 * vmin).padding(.horizontal, 2.4 * vmin)
                    ScrollView {
                        LazyVStack(spacing: 0.4 * vmin) { rows(vmin) }.padding(.top, 1 * vmin).padding(.bottom, 9 * vmin)
                    }
                    .scrollClipDisabled()
                    // More below fades out, and nothing is cut in half.
                    .mask {
                        VStack(spacing: 0) {
                            Color.black
                            LinearGradient(colors: [.black, .black.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 10 * vmin)
                        }
                        .padding(.horizontal, -3 * vmin)
                    }
                }
                .padding(.top, 5 * vmin).padding(.horizontal, 3 * vmin)
                .frame(width: 82 * vmin).frame(maxHeight: .infinity, alignment: .top)
                .clipShape(RoundedRectangle(cornerRadius: 4.4 * vmin, style: .continuous))
                .smokedGlass(radius: 4.4 * vmin, vmin: vmin)
                .padding(5 * vmin)
                .focusSection()
            }
        }
        .ignoresSafeArea()
        .onExitCommand { if page == .main { close() } else { go(.main) } }
        .onAppear { focus = "Name" }
        .alert(field?.rawValue ?? "", isPresented: Binding(get: { field != nil }, set: { if !$0 { field = nil } }), presenting: field) { field in
            TextField(field.rawValue, text: $typed)
            Button("OK") { take(field) }
            Button("Cancel", role: .cancel) {}
        } message: { field in
            switch field {
            case .name: Text("People see this when they choose where to share.")
            case .site: Text("People open it and type the code. Leave contrail.sh unless you run your own.")
            case .place: Text("A town. Its name goes to Open-Meteo, and then its position, for the weather. Nothing else does.")
            }
        }
    }

    private var title: String {
        switch page {
        case .main: "Settings"
        case .devices: "Devices"
        case .places: "Which one?"
        case .licences, .texts: "Licences"
        }
    }

    private func go(_ next: Page) {
        page = next
        focus = next == .main ? "Name" : nil
    }

    @ViewBuilder
    private func rows(_ vmin: CGFloat) -> some View {
        let settings = model.settings
        switch page {
        case .main:
            row("Name", model.name, vmin) { ask(.name, model.name) }
            row("Who may share", ["ask": "Ask each time", "open": "Anyone with the code", "known": "Devices it knows"][settings.approval.rawValue]!, vmin) {
                model.change { $0.approval = $0.approval.next }
            }
            row("Devices", model.devices.isEmpty ? "None yet" : "\(model.devices.count)", vmin) { if !model.devices.isEmpty { go(.devices) } }
            row("Place", settings.place.map { $0.name.isEmpty ? "\($0.lat), \($0.lon)" : $0.name } ?? "Not set", vmin) { ask(.place, "") }
            row("Weather", settings.place == nil ? "Needs a place" : settings.weather.rawValue.capitalized, vmin) { model.change { $0.weather = $0.weather.next } }
            row("Sky", settings.view.title, vmin) { model.change { $0.view = $0.view.next } }
            row("Clock", settings.showsClock ? "On" : "Off", vmin) { model.change { $0.showsClock.toggle() } }
            row("Date", settings.showsDate ? "On" : "Off", vmin) { model.change { $0.showsDate.toggle() } }
            row("Name on the screen", settings.showsName ? "On" : "Off", vmin) { model.change { $0.showsName.toggle() } }
            row("Card with the code", settings.card.rawValue.capitalized, vmin) { model.change { $0.card = $0.card.next } }
            row("Site", settings.site.isEmpty ? "None, this network only" : settings.site, vmin) { ask(.site, settings.site) }
            row("New code", "", vmin) { model.newCode(); close() }
            row("Licences", "", vmin) { go(.licences) }
        case .devices:
            ForEach(model.devices) { device in
                row(device.name, "Forget", vmin) {
                    model.forget(device)
                    if model.devices.count <= 1 { go(.main) }
                }
            }
        case .places:
            if let towns, !towns.isEmpty {
                ForEach(towns) { town in
                    row(town.place.name, town.region, vmin) {
                        model.change { $0.place = town.place }
                        go(.main)
                    }
                }
            } else {
                note(isLooking ? "Looking." : towns == nil ? "The weather service does not answer. Try again in a moment." : "No town of that name. Check the spelling, or name a larger one nearby.", vmin)
            }
            row("Back", "", vmin) { go(.main) }
        case .licences:
            ForEach(Licences.all) { licence in row(licence.name, licence.terms, vmin) {} }
            row("The full texts", "", vmin) { go(.texts) }
        case .texts:
            // The remote scrolls from one thing that can have the focus to the next.
            ForEach(Array(Licences.parts.enumerated()), id: \.offset) { _, part in
                Text(part).mona(Mona(1.7 * vmin, isMono: true)).foregroundStyle(Panel.soft).frame(maxWidth: .infinity, alignment: .leading).focusable()
            }
        }
    }

    private func note(_ words: String, _ vmin: CGFloat) -> some View {
        Text(words).mona(Mona(3 * vmin, cut: 44)).foregroundStyle(Panel.soft).frame(maxWidth: .infinity, alignment: .leading).padding(2.4 * vmin)
    }

    private func row(_ name: String, _ value: String, _ vmin: CGFloat, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: 3 * vmin) {
                Text(name).mona(Mona(3.2 * vmin, weight: 520, width: 102, cut: 44)).layoutPriority(1)
                Spacer(minLength: 0)
                Text(value).mona(Mona(3 * vmin, weight: 430, cut: 44)).opacity(0.7).lineLimit(1)
            }
            .padding(.horizontal, 2.4 * vmin).padding(.vertical, 1.9 * vmin)
        }
        .buttonStyle(RowStyle(radius: 2.2 * vmin)).focused($focus, equals: name)
    }

    private func ask(_ next: Field, _ value: String) {
        typed = value
        field = next
    }

    private func take(_ field: Field) {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        switch field {
        case .name: model.change { $0.name = text }
        case .site: if DisplayModel.isSite(text) { model.change { $0.site = text } }
        case .place:
            if text.isEmpty { return model.change { $0.place = nil } }
            if let place = Place(numbers: text) { return model.change { $0.place = place } }
            (towns, isLooking) = (nil, true)
            go(.places)
            Task {
                towns = await Town.named(text)
                isLooking = false
            }
        }
    }
}

private extension CaseIterable where Self: Equatable, AllCases.Index == Int {
    var next: Self {
        let all = Self.allCases, at = all.firstIndex(of: self)!
        return all[(at + 1) % all.count]
    }
}

private struct RowStyle: ButtonStyle {
    let radius: CGFloat
    func makeBody(configuration: Configuration) -> some View { Row(configuration: configuration, radius: radius) }

    private struct Row: View {
        let configuration: Configuration, radius: CGFloat
        @Environment(\.isFocused) private var isFocused
        var body: some View {
            configuration.label.foregroundStyle(isFocused ? Tokens.Colour.ink : Panel.ink)
                .background(isFocused ? Panel.ink : .clear, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                .scaleEffect(configuration.isPressed ? 0.985 : isFocused ? 1.015 : 1).animation(.easeOut(duration: Tokens.Motion.quick), value: isFocused)
        }
    }
}

private enum Panel {
    static let ink = Tokens.Colour.textOnInk, soft = Tokens.Colour.textOnInkSoft
}
