import ContrailKit
import ContrailLook
import SwiftUI

/// The settings, on the same card as everything else.
struct SettingsCard: View {
    let pocket: Pocket
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch pocket.page {
            case .name:
                Heading("Name", "Displays show it when they ask about this \(Pocket.device).")
                Entry(hint: UIDevice.current.name, text: pocket.sender.chosenName, label: "Name", check: { _ in true }) {
                    pocket.sender.rename($0)
                    pocket.page = .settings
                }
            case .site:
                Heading("Site", "Where codes are looked up. Leave contrail.sh, unless the display names another one.")
                Entry(hint: DisplaySettings.usualSite, text: pocket.sender.siteName == DisplaySettings.usualSite ? "" : pocket.sender.siteName, label: "Site", isAddress: true, check: { $0.isEmpty || DisplayModel.isSite($0) }) {
                    pocket.sender.site = $0.isEmpty ? DisplaySettings.usualSite : $0
                    pocket.page = .settings
                }
            case .displays:
                Heading("Your displays", pocket.known.isEmpty ? "None yet. Scan the code on a display to begin." : "A display that you forget asks for its code the next time.")
                list(pocket.known) { display in Button(display.name) { pocket.forget(display) }.buttonStyle(RowStyle(value: "Forget", end: nil)) }
            case .about:
                Heading("Contrail \(Vaults.version)", "Open source, under the Apache License 2.0.")
                rows {
                    Button("contrail.sh") { openURL(URL(string: "https://contrail.sh")!) }.buttonStyle(RowStyle())
                    line
                    Button("Made with") { pocket.page = .licences }.buttonStyle(RowStyle())
                }
            case .licences:
                Heading("Made with")
                list(Licences.all) { licence in Button(licence.name) { if let url = URL(string: licence.source) { openURL(url) } }.buttonStyle(RowStyle(value: licence.terms, end: nil)) }
                DisclosureGroup {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(Licences.parts.enumerated()), id: \.offset) { _, part in Text(part).typed(Mona(10.5, isMono: true)).foregroundStyle(Paper.soft) }
                    }
                } label: { Text("The full texts").typed(.row).frame(minHeight: 54) }
                .tint(Paper.soft).padding(.horizontal, 20)
            default:
                Heading("Settings")
                rows {
                    Button("Name") { pocket.page = .name }.buttonStyle(RowStyle(value: pocket.sender.name))
                    line
                    Button("Site") { pocket.page = .site }.buttonStyle(RowStyle(value: pocket.sender.siteName))
                    line
                    Button("Your displays") { pocket.page = .displays }.buttonStyle(RowStyle(value: pocket.known.isEmpty ? "None yet" : "\(pocket.known.count)"))
                    line
                    Button("Use this \(Pocket.device) as a display") { pocket.beDisplay() }.buttonStyle(RowStyle())
                    line
                    Button("About") { pocket.page = .about }.buttonStyle(RowStyle())
                }
            }
        }
        .padding(.bottom, 12)
    }

    private var line: some View { Hair().padding(.horizontal, margin) }
    private func rows(@ViewBuilder _ content: () -> some View) -> some View { VStack(spacing: 0, content: content).padding(.top, 10) }
    private func list<Item: Identifiable>(_ items: [Item], @ViewBuilder _ row: @escaping (Item) -> some View) -> some View {
        rows { ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
            if i > 0 { line }
            row(item)
        } }
    }

    /// One line to type in, and a button to keep it.
    private struct Entry: View {
        let hint: String
        @State var text: String
        let label: String
        var isAddress = false
        let check: (String) -> Bool, keep: (String) -> Void
        @State private var isWrong = false
        @FocusState private var isTyping: Bool

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                TextField("", text: $text).hint(hint, for: text).typed(Mona(16.5, weight: 500), most: 1.8).focused($isTyping).submitLabel(.done).onSubmit(go)
                    .keyboardType(isAddress ? .URL : .default).textInputAutocapitalization(isAddress ? .never : .words).autocorrectionDisabled(isAddress)
                    .padding(.horizontal, 16).frame(minHeight: 52).background(Paper.tint, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay { if isWrong { RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Paper.problem, lineWidth: 2) } }
                    .accessibilityLabel(label)
                if isWrong { Text("That is not a site. It looks like contrail.sh.").typed(Mona(14.5, weight: 560), most: 2).foregroundStyle(Paper.problem) }
                Button("Done", action: go).buttonStyle(BroadStyle(.main))
            }
            .padding(.horizontal, margin).padding(.top, 18).padding(.bottom, margin - 12)
            .onAppear { isTyping = true }.onChange(of: text) { isWrong = false }
        }

        private func go() {
            let kept = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if check(kept) { keep(kept) } else { isWrong = true }
        }
    }
}
