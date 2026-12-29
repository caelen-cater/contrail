import ContrailCore
import Foundation

/// Every sentence that people read: what went wrong, then what to do next.
public enum Words {
    /// On a display that others share to.
    public enum Display {
        public static let replaced = "This display is a copy of another one, and only one of them can work. Delete the app here and install it again."

        public static func refused(_ site: String) -> String {
            "\(site) turned this display away. Check the site in the settings."
        }

        public static func failed(_ code: ErrorCode) -> String {
            switch code {
            case .drm: "This video is protected and can’t be cast."
            case .format: "This display can’t play that format."
            case .rtcFailed: "The connection to the other device was lost."
            default: "This could not be loaded. Check the link and try again."
            }
        }
    }

    public struct Message: Equatable, Sendable {
        public var title: String
        public var body: String
        /// What a person can do about it.
        public var remedy: Remedy?
    }

    public enum Remedy: Sendable {
        case tryAgain, typeCode, somethingElse, replace, openPrivacySettings, openNetworkSettings, openSettings

        public var label: String {
            switch self {
            case .tryAgain: "Try again"
            case .typeCode: "Type the code"
            case .somethingElse: "Show something else"
            case .replace: "Replace it"
            case .openPrivacySettings, .openNetworkSettings: "Open System Settings"
            case .openSettings: "Open Settings"
            }
        }
    }

    /// What went wrong and what to do next. Every reason has its own words, and they are the web sender's
    /// (apps/web/src/words.ts) wherever that is right for an app.
    /// - Parameter device: what people call this device.
    public static func explain(_ failure: ShareFailure, display: String?, device: String = "device", now: Date = Date()) -> Message {
        let tv = display ?? "the display", Tv = display ?? "The display", site = failure.site ?? DisplaySettings.usualSite
        func say(_ title: String, _ body: String, _ remedy: Remedy? = nil) -> Message {
            Message(title: title, body: body, remedy: remedy)
        }
        switch failure.reason {
        case .badLink:
            return say("This link is not complete", "Part of it is missing. Scan the QR code on the display again, or type the code next to it.", .typeCode)
        case .linkChanged:
            return say("The code on \(tv) has changed", "It changes after each use, and every hour. Scan or type the new one.", .typeCode)
        case .badCode:
            return say("That code did not work", "Look at the display again. The code may have changed since you read it.", .typeCode)
        case .codeUnknown:
            return say("\(site) does not know this code", "It changes after each use, and every hour. Look again, and check that the display says \(site) next to it.", .typeCode)
        case .tooManyCodes:
            let wait = failure.retryAfter.map { comeBack(in: $0, from: now) } ?? "in about 15 minutes"
            return say("Too many wrong codes", "\(Tv) takes typed codes again \(wait). Scanning its QR code still works.", .typeCode)
        case .sameNetworkOnly:
            return say("\(Tv) is on another network", "It only talks to devices on its own network. Join the same Wi-Fi, then try again.", .tryAgain)
        case .offline:
            return say("\(Tv) is not online", "Check that it is switched on and has a network connection.", .tryAgain)
        case .noConnection:
            return say("No connection to \(site)", "Check your internet connection. Some work and guest networks block sites like this one.", .tryAgain)
        case .siteBusy:
            return say("\(site) is busy", "Too many people on your network are connecting at once. Try again \(comeBack(in: failure.retryAfter ?? 30, from: now)).", .tryAgain)
        case .timeout:
            return say("\(Tv) did not answer", "It may be starting up or have a slow connection. Give it a moment.", .tryAgain)
        case .forgotten:
            return say("\(Tv) does not know this \(device)", "It was removed there, or the display was reset. Scan the QR code or type the code to get back in.", .typeCode)
        case .wrongDevice:
            return say("This is not the display you used before", "Something else answers in place of \(tv), so nothing was shared. If the display was reset, forget it here and type its new code.", .typeCode)
        case .crowded:
            return say("Too many people are using \(tv)", "Someone has to leave before you can join. Try again in a minute.", .tryAgain)
        case .outOfDate:
            return say("This app and \(tv) do not match", "One of them is out of date. Update this app first. If that does not help, the display needs an update.")
        case .declined:
            return say("Someone said no on \(tv)", "If that was a mistake, type the code again. The code is new after every no.", .typeCode)
        case .noAnswer:
            return say("Nobody answered on \(tv)", "The question goes away after a minute, and the code changes. Go to the display first, then type its code again.", .typeCode)
        case .notAllowed:
            return say("\(Tv) does not take new visitors", "Ask whoever looks after it to let this \(device) in.")
        case .wrongNumber:
            return say("That is not the number", "Look at \(tv) again.")
        case .tooManyNumbers:
            return say("Three wrong numbers", "\(Tv) has a new code now. Type it to try again.", .typeCode)
        case .codeReplaced:
            return say("The code on \(tv) has changed", "Someone else was turned down, and then the code changes for everybody who was waiting. Type the new one.", .typeCode)
        case .visitOver:
            return say("Your visit to \(tv) is over", "It forgets visitors ten minutes after they last showed something. Type the code to go on.", .typeCode)
        case .switchedOff:
            return say("\(Tv) was switched off", "Switch it on, then try again.", .tryAgain)
        case .busy:
            return say("\(failure.owner ?? "Someone") is showing something on \(tv)", "Yours can replace it.", .replace)
        case .notSupported:
            switch failure.mode {
            case .url: return say("\(Tv) cannot play links", "It can show something else from here.", .somethingElse)
            case .file: return say("\(Tv) cannot play files from here", "A link to a video or picture may work.", .somethingElse)
            default: return say("\(Tv) cannot show a live picture", "It can play videos and pictures from a link.", .somethingElse)
            }
        case .nothingOn:
            return say("Nothing is on \(tv) any more", "It ended just before you pressed.", .somethingElse)
        case .badAddress:
            return say("That is not a web address", "It has to look like https://example.org/film.mp4.")
        case .loadFailed:
            return say("\(Tv) could not open that", "The address may be wrong, or only work where you are signed in. Use one that leads straight to a video, a picture or music.", .somethingElse)
        case .format:
            return say("\(Tv) cannot play this format", "MP4 videos, MP3 music and JPEG or PNG pictures nearly always work.", .somethingElse)
        case .protected:
            return say("This video is protected", "Its makers do not let it leave their own apps, so it cannot be shown this way. Try their app on the TV itself.", .somethingElse)
        case .fileGone:
            return say("The file could not be read any more", "It may have been moved, renamed or deleted.", .somethingElse)
        case .noPath:
            return say("This network keeps you and \(tv) apart", "Guest and office networks often do. Put both on the same home Wi-Fi or on a phone’s hotspot. Links play even so, because the display opens them itself.", .tryAgain)
        case .connectionLost:
            return say("The connection to \(tv) broke", "Nothing is being shared now. If it happens often, move closer to the Wi-Fi.", .tryAgain)
        case .screenBlocked:
            return say("Your Mac is blocking screen sharing", "Open System Settings, then Privacy & Security, then Screen & System Audio Recording. Switch on Contrail, quit it and open it again.", .openPrivacySettings)
        case .screenFailed:
            return say("Sharing could not start", device == "Mac" ? "Try once more, or choose another window." : "Try once more. If it does not help, restart this \(device).", .tryAgain)
        case .cameraBlocked:
            return say("Contrail may not use the camera", "Allow it in Settings, then come back.", .openSettings)
        case .cameraFailed:
            return say("The camera is not free", "Another app may be using it. Close that app, then try again.", .tryAgain)
        case .networkBlocked:
            return say("Contrail may not use your network", "So it cannot find displays here or share to them directly. Switch on Contrail in \(device == "Mac" ? "System Settings" : "Settings"), under Privacy & Security, Local Network.", device == "Mac" ? .openNetworkSettings : .openSettings)
        case .noDisplay:
            return say("No display has been chosen", "Open Contrail, go to a display and press Share this screen there.")
        case .cancelled:
            return say("Nothing was shared", "You closed the window before choosing.", .tryAgain)
        case .unexpected:
            return say("Something went wrong with \(tv)", "Try again. If it keeps happening, switch the display off and on.", .tryAgain)
        }
    }

    /// Why the screen is not on the display, or not any more, as the system says it over whatever is on the screen then.
    public static func ending(_ failure: ShareFailure?, display: String?, device: String) -> String {
        let tv = display ?? "the display"
        guard let failure else { return "Your screen is no longer on \(tv)." }
        // Nobody can press a button there.
        if failure.reason == .busy { return "\(failure.owner ?? "Someone") is showing something on \(tv). To put your screen in its place, open Contrail and press Share this screen there." }
        let said = explain(failure, display: display, device: device)
        return "\(said.title). \(said.body)"
    }

    // MARK: What a sending device says

    /// The heading of a scene that says nothing about a display or a device.
    public static func heading(_ scene: SendView.Scene) -> (title: String, body: String) {
        var view = SendView()
        view.scene = scene
        return heading(view)
    }

    /// The heading of a scene, and the sentence under it.
    public static func heading(_ view: SendView) -> (title: String, body: String) {
        let tv = view.display.map(together) ?? "the display", device = view.device
        if !view.isConnected { return ("The connection to \(tv) dropped", "Getting it back. This takes a moment.") }
        switch view.scene {
        case .home:
            if let wish = view.wish { return ("Where should \(thing(wish)) go?", view.choices.isEmpty ? "Scan the code on a display, or type it." : "") }
            if view.choices.isEmpty { return ("Share to a display", "Scan its QR code, or type the code under it.") }
            return (view.choices.contains(where: \.isKnown) ? "Your displays" : "On this network", "")
        case .finding: return ("Finding the display", "This takes a moment.")
        case .which: return ("Which one is it?", "More than one display shows a code like that.")
        case .ready: return ("Share to \(view.display.map(together) ?? "this display")", "Nothing is shown until you choose something.")
        case .asking: return ("Asking \(tv)", "This takes a moment.")
        case .queue: return ("Waiting for \(tv)", "It asks about one person at a time. Yours comes up by itself.")
        case .approve: return ("Say yes on \(tv)", "It is asking about \(view.me). Use its remote or touch its screen.")
        case .number: return ("Type the number \(tv) shows", "Two digits, for \(view.me).")
        case .sending: return ("Putting it on \(tv)", "This takes a moment.")
        case .replace(let owner): return ("\(owner ?? "Someone") is showing something on \(tv)", "Yours can replace it.")
        case .mirror(isHeld: true): return ("Paused on \(tv)", "It keeps the last picture. Nobody sees what you do now.")
        case .mirror:
            return view.source == .camera ? ("\(view.display.map(together) ?? "The display") shows your camera", "Keep Contrail open.")
                : ("Your screen is on \(tv)", "Go to any other app. It stays there until you stop it.")
        case .remote(let playing): return heading(playing, tv, device)
        case .trouble(let failure):
            let said = explain(failure, display: view.display, device: device)
            return (said.title, said.body)
        }
    }

    private static func heading(_ playing: SendView.Playing, _ tv: String, _ device: String) -> (String, String) {
        if let owner = playing.owner { return ("\(owner) is showing something on \(tv)", playing.isMirror ? "" : "You can control it from here too.") }
        let title = switch playing.state {
        case .playing: playing.isPicture ? "Showing on \(tv)" : "Playing on \(tv)"
        case .paused: "Paused on \(tv)"
        case .ended: "Finished on \(tv)"
        case .error: "Stopped on \(tv)"
        default: "Loading on \(tv)"
        }
        return (title, playing.needsUs ? "Keep Contrail open. It comes from this \(device)." : "You can leave. It goes on without this \(device).")
    }

    /// Why the list of displays is shorter than the room is full of them.
    public static let hidden = "Displays on this network stay hidden, because Contrail may not use it."

    /// What stands between this device and the cast, or what has just happened to it.
    public static func line(_ view: SendView) -> String? {
        let tv = view.display ?? "the display", Tv = view.display ?? "The display"
        // While the connection is down nobody knows, and the heading says that it is.
        if !view.isConnected { return nil }
        switch view.hidden {
        case .displayOff: return "\(Tv) seems to be switched off."
        case .some: return "\(Tv) is showing something else for a moment. This comes back by itself."
        case nil: break
        }
        return switch view.note {
        case .replaced: "It took the place of what you were showing."
        case .stopped: "Someone stopped it on \(tv)."
        case nil: nil
        }
    }

    /// What is known of a live picture before anybody wonders.
    public static func facts(_ view: SendView) -> String {
        let sound = view.takesSound ? nil : "\(view.display ?? "The display") plays no sound of a shared screen."
        return [sound, "Netflix, Disney+ and other protected video stays black."].compactMap { $0 }.joined(separator: " ")
    }

    private static func thing(_ source: Sharing.Source) -> String {
        switch source {
        case .screen: "your screen"
        case .camera: "your camera"
        case .link: "your link"
        case .file(let name): name.isEmpty ? "it" : "“\(name.count <= 28 ? name : "\(name.prefix(16))…\(name.suffix(9))")”"
        }
    }

    /// A short name is not split over two lines.
    private static func together(_ name: String) -> String { name.count <= 18 ? name.replacingOccurrences(of: " ", with: "\u{a0}") : name }

    /// What is wrong with a character that was typed.
    public static func rejected(_ character: TypedCode.Rejected) -> String {
        switch character {
        case .o: "No code has an O or a 0 in it. It may be a Q or a D."
        case .i: "No code has a 1, an I or an L in it. It may be a 7, a T or a J."
        case .other: "Codes only have letters and numbers in them."
        }
    }

    /// `83000` for somebody who listens: `1 minute 23 seconds`.
    public static func spoken(_ milliseconds: Int64) -> String {
        let seconds = max(0, milliseconds) / 1_000
        let parts = [(seconds / 3_600, "hour"), (seconds / 60 % 60, "minute"), (seconds % 60, "second")].filter { $0.0 > 0 }
        return parts.isEmpty ? "0 seconds" : parts.map { "\($0) \($1)\($0 == 1 ? "" : "s")" }.joined(separator: " ")
    }

    /// When to come back: `in 14 minutes, at about 16:20`.
    static func comeBack(in seconds: Int64, from now: Date) -> String {
        func count(_ number: Int64, _ one: String) -> String { "\(number) \(one)\(number == 1 ? "" : "s")" }
        if seconds < 60 { return "in \(count(max(1, seconds), "second"))" }
        let minutes = (seconds + 59) / 60, wait = minutes < 100 ? count(minutes, "minute") : count((minutes + 30) / 60, "hour")
        let at = now.addingTimeInterval(Double(seconds)).formatted(date: .omitted, time: .shortened)
        return "in \(wait), at about \(at)"
    }

    /// `83000` is `1:23`. Hours appear when the longest time next to it has them.
    public static func time(_ milliseconds: Int64, of longest: Int64? = nil) -> String {
        let seconds = max(0, milliseconds) / 1_000, two = { (number: Int64) in number < 10 ? "0\(number)" : "\(number)" }
        let minutes = seconds / 60 % 60, hours = seconds / 3_600
        return (longest ?? milliseconds) >= 3_600_000
            ? "\(hours):\(two(minutes)):\(two(seconds % 60))" : "\(minutes):\(two(seconds % 60))"
    }
}
