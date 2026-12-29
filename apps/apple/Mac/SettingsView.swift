import ContrailKit
import ContrailLook
import SwiftUI

struct SettingsView: View {
    enum Tab { case sharing, display, about }
    let desk: Desk
    @State var tab = Tab.sharing

    var body: some View {
        TabView(selection: $tab) {
            Sharing(desk: desk).frame(height: 380).tabItem { Label("Sharing", systemImage: "rectangle.on.rectangle") }.tag(Tab.sharing)
            AsDisplay(desk: desk).frame(height: 560).tabItem { Label("As a display", systemImage: "display") }.tag(Tab.display)
            About().frame(height: 380).tabItem { Label("About", systemImage: "info.circle") }.tag(Tab.about)
        }
        .frame(width: 480)
    }

    /// What this Mac shows, and whom it lets in, when others share to it.
    private struct AsDisplay: View {
        @Bindable var desk: Desk
        @State private var name = ""
        @State private var town = ""
        @State private var towns: [Town]?
        @State private var isLooking = false

        var body: some View {
            Form {
                Section {
                    TextField("Name", text: $name, prompt: Text(Host.current().localizedName ?? "Mac")).onSubmit(take)
                    Picker("Who may share", selection: $desk.asDisplay.approval) {
                        Text("Ask each time").tag(DisplaySettings.Approval.ask)
                        Text("Anyone with the code").tag(DisplaySettings.Approval.open)
                        Text("Devices it knows").tag(DisplaySettings.Approval.known)
                    }
                }
                Section("Home screen") {
                    Picker(selection: $desk.asDisplay.view) { ForEach(DisplaySettings.View.allCases, id: \.self) { Text($0.title) } } label: {
                        Text("View of the sky")
                        Text(desk.asDisplay.view.words)
                    }
                    Toggle("Name", isOn: $desk.asDisplay.showsName)
                    Toggle("Clock", isOn: $desk.asDisplay.showsClock)
                    Toggle("Date", isOn: $desk.asDisplay.showsDate)
                    Picker("Card with the code", selection: $desk.asDisplay.card) { ForEach(DisplaySettings.CardShape.allCases, id: \.self) { Text($0.rawValue.capitalized) } }
                }
                Section {
                    if let place = desk.asDisplay.place {
                        LabeledContent(place.name.isEmpty ? "\(place.lat), \(place.lon)" : place.name) { Button("Forget") { desk.asDisplay.place = nil } }
                        Picker("Weather", selection: $desk.asDisplay.weather) { ForEach(DisplaySettings.WeatherShown.allCases, id: \.self) { Text($0.rawValue.capitalized) } }
                        Picker("Temperature in", selection: $desk.asDisplay.unit) { ForEach(DisplaySettings.Unit.allCases, id: \.self) { Text($0.rawValue.capitalized) } }
                    } else {
                        TextField("Town", text: $town, prompt: Text("Chicago")).onSubmit(look)
                        if let towns, !towns.isEmpty {
                            ForEach(towns) { found in
                                LabeledContent { Button("Choose") { (desk.asDisplay.place, self.towns) = (found.place, nil) } } label: {
                                    Text(found.place.name)
                                    Text(found.region)
                                }
                            }
                        } else if isLooking || towns != nil {
                            Text(isLooking ? "Looking." : "No town of that name. Check the spelling, or name a larger one nearby.").foregroundStyle(.secondary)
                        }
                    }
                } header: { Text("Place") } footer: {
                    Text("For the weather, and for the sun where it really is. The town’s name goes to Open-Meteo, and then its position. Nothing else does.").foregroundStyle(.secondary)
                }
            }
            .formStyle(.grouped).onAppear { name = desk.asDisplay.name }.onDisappear(perform: take)
        }

        private func take() { desk.asDisplay.name = name.trimmingCharacters(in: .whitespacesAndNewlines) }

        private func look() {
            if let place = Place(numbers: town) { return desk.asDisplay.place = place }
            (towns, isLooking) = (nil, true)
            Task {
                towns = await Town.named(town) ?? []
                isLooking = false
            }
        }
    }

    private struct Sharing: View {
        @Bindable var desk: Desk
        @State private var site = ""

        var body: some View {
            Form {
                Section {
                    TextField("Site", text: $site, prompt: Text(DisplaySettings.usualSite)).onSubmit(take)
                } footer: {
                    Text("Where codes are looked up. Leave contrail.sh, unless the display names another one.").foregroundStyle(.secondary)
                }
                Section("Your displays") {
                    if desk.sender.known.isEmpty { Text("None yet. Type the code on a display to begin.").foregroundStyle(.secondary) }
                    ForEach(desk.sender.known) { known in
                        LabeledContent(known.name) { Button("Forget") { desk.sender.forget(known) } }
                    }
                }
            }
            .formStyle(.grouped).onAppear { site = desk.sender.site }.onDisappear(perform: take)
        }

        private func take() {
            let text = site.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty { desk.sender.site = DisplaySettings.usualSite } else if DisplayModel.isSite(text) { desk.sender.site = text }
            site = desk.sender.site
        }
    }

    private struct About: View {
        var body: some View {
            Form {
                Section {
                    LabeledContent("Contrail", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                    Link("contrail.sh", destination: URL(string: "https://contrail.sh")!)
                }
                Section("Made with") {
                    ForEach(Licences.all) { licence in
                        LabeledContent(licence.name) { Link(licence.terms, destination: URL(string: licence.source)!) }
                    }
                    DisclosureGroup("The full texts") {
                        LazyVStack(alignment: .leading) {
                            ForEach(Array(Licences.parts.enumerated()), id: \.offset) { _, part in Text(part).font(.system(size: 10, design: .monospaced)).textSelection(.enabled) }
                        }
                    }
                }
            }
            .formStyle(.grouped)
        }
    }
}
