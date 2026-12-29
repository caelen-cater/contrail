#if DEBUG
import ContrailKit
import ContrailLook
import SwiftUI

/// Says when the screen shows a scene and nothing on it moves any more, however slow the simulator is. A picture that is
/// taken before that is one of the scene before.
@MainActor
final class Rest: NSObject {
    private struct Restless: Error, CustomStringConvertible { let description: String }

    private var isKeyboardUp = false
    private var steady = 0, last = 0.0

    override init() {
        super.init()
        let post = NotificationCenter.default
        post.addObserver(self, selector: #selector(up), name: UIResponder.keyboardDidShowNotification, object: nil)
        post.addObserver(self, selector: #selector(down), name: UIResponder.keyboardDidHideNotification, object: nil)
    }

    @objc private func up() { isKeyboardUp = true }
    @objc private func down() { isKeyboardUp = false }

    @objc private func tick(_ link: CADisplayLink) {
        steady = link.timestamp - last < 0.35 ? steady + 1 : 0
        last = link.timestamp
    }

    func wait(isDrawn: () -> Bool, hasKeyboard: () -> Bool) async throws {
        let link = CADisplayLink(target: self, selector: #selector(tick)), end = Date().addingTimeInterval(35)
        link.add(to: .main, forMode: .common)
        defer { link.invalidate() }
        while !isDrawn() || isKeyboardUp != hasKeyboard() {
            if Date() > end { throw Restless(description: isDrawn() ? "the keyboard did not \(hasKeyboard() ? "come" : "go")" : "it was not drawn") }
            try await Task.sleep(for: .milliseconds(50))
        }
        // The longest move of a card takes less than half a second, and then several pictures come one after the other.
        try await Task.sleep(for: .milliseconds(700))
        steady = 0
        while steady < 8 {
            if Date() > end { throw Restless(description: "it does not come to rest") }
            try await Task.sleep(for: .milliseconds(50))
        }
    }
}

/// Every scene of the app without a display, for pictures: the command `scene <name>` of the puppet shows one.
@MainActor
enum Gallery {
    struct Shown { var view = SendView(), page = Pocket.Page.main, code = "", problem: String?, backdrop: String? }

    static func view(_ name: String) -> Shown? {
        var shown = Shown()
        shown.view.device = Pocket.device
        shown.view.me = Pocket.isPad ? "Ada’s iPad" : "Ada’s iPhone"
        shown.view.display = "Kitchen TV"
        let film: SendView.Playing = {
            var film = SendView.Playing(title: "Big Buck Bunny", duration: 596_000, level: 40)
            film.position = 83_000
            return film
        }()
        let displays: [SendView.Choice] = [.init(id: "a", name: "Kitchen TV", isHere: true), .init(id: "b", name: "Meeting room 2"), .init(id: "c", name: "Lobby", isKnown: false, isHere: true)]
        func trouble(_ reason: ShareFailure.Reason) { shown.view.scene = .trouble(ShareFailure(reason, site: "contrail.sh")) }
        switch name {
        case "start", "home", "wish", "settings", "displays", "about", "name", "site":
            shown.view.display = nil
            if name != "start" { shown.view.choices = displays }
            if name == "wish" { shown.view.wish = .file("Harbour.mp4") }
            shown.page = ["settings": .settings, "displays": .displays, "about": .about, "name": .name, "site": .site][name] ?? .main
        case "code", "code-typed", "code-wrong", "finding-code":
            shown.view.display = nil
            shown.page = .code
            shown.code = ["code": "", "code-typed": "K7 4M9", "code-wrong": "RR 4M9X", "finding-code": "K7 4M9X"][name]!
            if name == "code-wrong" {
                let said = Words.explain(ShareFailure(.codeUnknown), display: nil)
                shown.problem = "\(said.title). \(said.body)"
            }
            if name == "finding-code" { shown.view.scene = .finding }
        case "which":
            shown.view.display = nil
            shown.view.scene = .which([.init(id: "a", name: "Kitchen TV", isKnown: false, isHere: true), .init(id: "b", name: "Studio", isKnown: false, isHere: true), .init(id: "c", name: "Another display", isKnown: false)])
        case "hidden":
            shown.view.display = nil
            shown.view.choices = [displays[1]]
            shown.view.isNetworkBlocked = true
        case "finding":
            shown.view.display = nil
            shown.view.scene = .finding
        case "scan":
            shown.view.display = nil
            (shown.page, shown.backdrop) = (.scan, "room")
        case "ready": shown.view.scene = .ready
        case "address":
            shown.view.scene = .ready
            shown.page = .address
        case "approve": shown.view.scene = .approve(until: Date(timeIntervalSinceNow: 48))
        case "number": shown.view.scene = .number(until: Date(timeIntervalSinceNow: 48))
        case "queue": shown.view.scene = .queue
        case "sending": shown.view.scene = .sending
        case "replace": shown.view.scene = .replace(owner: "Sam")
        case "mirror": (shown.view.scene, shown.view.source) = (.mirror(isHeld: false), .screen)
        case "mirror-held": (shown.view.scene, shown.view.source) = (.mirror(isHeld: true), .screen)
        case "camera": (shown.view.scene, shown.view.source, shown.backdrop) = (.mirror(isHeld: false), .camera, "camera")
        case "remote": shown.view.scene = .remote(film)
        case "remote-theirs":
            var theirs = film
            theirs.owner = "Sam"
            theirs.state = .paused
            shown.view.scene = .remote(theirs)
        case "photo":
            var photo = SendView.Playing(title: "Harbour")
            (photo.isPicture, photo.needsUs, photo.isSeekable) = (true, true, false)
            (shown.view.scene, shown.view.source, shown.backdrop) = (.remote(photo), .file("Harbour"), "photo")
        case "trouble": trouble(.noPath)
        case "trouble-code": trouble(.declined)
        case "trouble-network":
            shown.view.display = nil
            trouble(.networkBlocked)
        case "dropped":
            shown.view.scene = .remote(film)
            shown.view.isConnected = false
        default: return nil
        }
        return shown
    }

    /// Something that looks like a photo or a room, drawn here so that nobody's picture has to be in the repository.
    @ViewBuilder
    static func backdrop(_ name: String, _ free: EdgeInsets) -> some View {
        if name == "photo" {
            Color.black.overlay { hills.aspectRatio(4 / 3, contentMode: .fit).frame(maxWidth: .infinity, maxHeight: .infinity).padding(free) }
        } else { hills }
    }

    private static var hills: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .linearGradient(
                Gradient(colors: [Color(.sRGB, red: 0.93, green: 0.79, blue: 0.62), Color(.sRGB, red: 0.98, green: 0.92, blue: 0.82)]), startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height * 0.7)
            ))
            for i in 0..<4 {
                let number = Double(i), depth = number / 3, high = Double(size.height), wide = Double(size.width)
                var hill = Path()
                hill.move(to: CGPoint(x: 0, y: size.height))
                for x in stride(from: 0.0, through: wide, by: 4) {
                    let u = x / wide, wave: Double = sin(u * 6 + number * 2.1) + 0.5 * sin(u * 13 + number)
                    hill.addLine(to: CGPoint(x: x, y: high * (0.52 + 0.13 * depth + 0.05 * wave)))
                }
                hill.addLine(to: CGPoint(x: size.width, y: size.height))
                context.fill(hill, with: .color(Color(.sRGB, red: 0.62 - 0.5 * depth, green: 0.62 - 0.38 * depth, blue: 0.68 - 0.32 * depth)))
            }
        }
    }
}
#endif
