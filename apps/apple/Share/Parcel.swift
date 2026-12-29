import ContrailKit
import ContrailMedia
import Observation
import UIKit
import UniformTypeIdentifiers

/// What another app has handed over, on its way to a display.
@MainActor @Observable
final class Parcel {
    enum Content: Sendable { case link(String), file(URL, name: String) }

    let sharing = Sharing(SenderModel(profile: Vaults.profile(part: "ios"), vault: Vaults.shared, drawer: Drawer(nil)) { URLSessionWire() })
    private(set) var content: Content?
    /// It is nothing that a display could show.
    private(set) var isUseless = false
    @ObservationIgnored var close: (() -> Void)?
    @ObservationIgnored var holds: ((Bool) -> Void)?

    @ObservationIgnored private var network: NetworkWatch?
    static let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
    var view: SendView { sharing.view(device: Self.device) }

    init(_ attachments: [NSItemProvider]) {
        nonisolated(unsafe) let attachments = attachments
        network = NetworkWatch { [sharing] in if $0 { sharing.display?.hurry() } }
        Task {
            for attachment in attachments {
                nonisolated(unsafe) let attachment = attachment
                if let found = await Self.read(attachment) {
                    content = found
                    break
                }
            }
            isUseless = content == nil
        }
    }

    /// What people call it.
    var name: String {
        switch content {
        case .link(let address): Address.title(address)
        case .file(_, let name): name
        case nil: ""
        }
    }

    private nonisolated static func read(_ attachment: NSItemProvider) async -> Content? {
        for type in [UTType.movie, .image, .audio] where attachment.hasItemConformingToTypeIdentifier(type.identifier) {
            let given = attachment.suggestedName
            let file: URL? = await withCheckedContinuation { continuation in
                _ = attachment.loadFileRepresentation(forTypeIdentifier: type.identifier) { file, _ in
                    // The system takes it away again as soon as this returns.
                    let copy = file.map { URL.temporaryDirectory.appending(path: "\(UUID().uuidString).\($0.pathExtension)") }
                    guard let file, let copy, (try? FileManager.default.copyItem(at: file, to: copy)) != nil else { return continuation.resume(returning: nil) }
                    continuation.resume(returning: copy)
                }
            }
            guard let file else { continue }
            return .file(Stills.ready(file), name: given.map(Address.withoutEnding) ?? (type == .image ? "Photo" : type == .movie ? "Video" : "Music"))
        }
        if attachment.canLoadObject(ofClass: URL.self) {
            let url: URL? = await withCheckedContinuation { continuation in _ = attachment.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) } }
            return url.flatMap { Address.media($0.absoluteString) }.map { .link($0) }
        }
        return nil
    }

    // MARK: On its way

    func send(to choice: SendView.Choice) {
        guard let content, let display = sharing.sender.known.first(where: { $0.id == choice.id }) else { return }
        Task {
            switch content {
            case .link(let address): await sharing.play(address: address, title: name)
            case .file(let file, let name):
                holds?(true)
                await sharing.show(file: file, name: "\(name).\(file.pathExtension)")
            }
            await sharing.reach { await $0.open(display) }
        }
    }

    /// A link plays on by itself. A file ends here.
    func leave() {
        sharing.leave()
        if case .file(let file, _) = content { try? FileManager.default.removeItem(at: file) }
        close?()
    }
}
