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
        case tryAgain, typeCode, somethingElse, replace, openPrivacySettings

        public var label: String {
            switch self {
            case .tryAgain: "Try again"
            case .typeCode: "Type the code"
            case .somethingElse: "Show something else"
            case .replace: "Replace it"
            case .openPrivacySettings: "Open System Settings"
            }
        }
    }

    /// What went wrong and what to do next. Every reason has its own words, and they are the web sender's
    /// (apps/web/src/words.ts) wherever that is right for an app.
    public static func explain(_ failure: ShareFailure, display: String?, now: Date = Date()) -> Message {
        let tv = display ?? "the display", Tv = display ?? "The display", site = failure.site ?? DisplaySettings.usualSite
        func say(_ title: String, _ body: String, _ remedy: Remedy? = nil) -> Message {
            Message(title: title, body: body, remedy: remedy)
        }
        switch failure.reason {
        case .badLink:
            return say("This link is not complete", "Part of it is missing. Scan the QR code on the display again, or type the code next to it.", .typeCode)
        case .linkChanged:
            return say("The code on \(tv) has changed", "It changes after each use, and every hour. Scan the new QR code, or type the new code.", .typeCode)
        case .badCode:
            return say("That code did not work", "Look at the display again. The code may have changed since you read it.", .typeCode)
        case .codeUnknown:
            return say("\(site) does not know this code", "Look at the code again, and check that the display says \(site) next to it.", .typeCode)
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
            return say("\(Tv) does not know this device", "It was removed there, or the display was reset. Scan the QR code or type the code to get back in.", .typeCode)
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
            return say("\(Tv) does not take new visitors", "Ask whoever looks after it to let this device in.")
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
            return say("Sharing could not start", "Try once more, or choose another window.", .tryAgain)
        case .cancelled:
            return say("Nothing was shared", "You closed the window before choosing.", .tryAgain)
        case .unexpected:
            return say("Something went wrong with \(tv)", "Try again. If it keeps happening, switch the display off and on.", .tryAgain)
        }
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
