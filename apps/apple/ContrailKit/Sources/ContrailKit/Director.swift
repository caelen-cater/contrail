import Foundation

/// Decides what is on the display and when it changes hands. The screen goes between home, black and the cast, and
/// video is put in place or taken away only while the screen says that it is black, so nobody sees it happen. The
/// receiver for Linux works the same way (apps/receiver-linux/src/director.rs).
public struct Director {
    public enum Phase: String, Sendable {
        case home, starting, live, ending

        /// What the screen has to show in this phase.
        public var wants: Shown {
            switch self {
            case .home: .home
            case .live: .cast
            case .starting, .ending: .black
            }
        }
    }

    /// What the screen shows once it has finished moving.
    public enum Shown: Sendable {
        case home, black, cast
    }

    private enum Cast {
        case none
        /// There is a cast, and nothing to see yet.
        case waiting
        /// Its first picture is there.
        case ready
        /// It has no picture. The screen stays black and says what is playing.
        case soundOnly
    }

    /// How long the screen may take before the show goes on without it.
    private static let patience: Int64 = 1_600

    private var cast = Cast.none
    private var page = Shown.home
    private var askedAt: Int64?
    public private(set) var phase = Phase.home
    /// Whether video is on the display, or was left there until the black covers it.
    public private(set) var isVideoOn = false

    public init() {}

    public mutating func castStarted(_ now: Int64) { set(.waiting, now) }

    public mutating func pictureReady(_ now: Int64) {
        if cast != .none { set(.ready, now) }
    }

    public mutating func soundOnly(_ now: Int64) {
        if cast == .waiting { set(.soundOnly, now) }
    }

    /// The cast failed or starts over. Its last picture goes, and it is still a cast.
    public mutating func pictureGone(_ now: Int64) {
        if cast != .none { set(.waiting, now) }
    }

    public mutating func castEnded(_ now: Int64) { set(.none, now) }

    public mutating func shows(_ shown: Shown, _ now: Int64) {
        page = shown
        settle(now)
    }

    public var deadline: Int64? { askedAt.map { $0 + Self.patience } }

    /// A screen that hangs must not keep a cast off the display.
    public mutating func tick(_ now: Int64) {
        if let deadline, now >= deadline { shows(phase.wants, now) }
    }

    private mutating func set(_ next: Cast, _ now: Int64) {
        cast = next
        settle(now)
    }

    private mutating func settle(_ now: Int64) {
        let wantsVideo = cast == .ready
        if page == .black { isVideoOn = wantsVideo }
        let next: Phase = switch (cast, isVideoOn) {
        case (.none, false): .home
        case (.ready, true): .live
        case (.ready, false), (.waiting, false), (.soundOnly, false): .starting
        case (.none, true), (.waiting, true), (.soundOnly, true): .ending
        }
        if next != phase {
            phase = next
            askedAt = now
        }
        if page == phase.wants { askedAt = nil }
    }
}
