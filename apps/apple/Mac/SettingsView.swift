import ContrailKit
import ContrailLook
import SwiftUI

struct SettingsView: View {
    let desk: Desk

    var body: some View {
        TabView {
            Sharing(desk: desk).tabItem { Label("Sharing", systemImage: "rectangle.on.rectangle") }
            About().tabItem { Label("About", systemImage: "info.circle") }
        }
        .frame(width: 460, height: 380)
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
