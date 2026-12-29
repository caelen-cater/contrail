import ContrailCore
import Foundation

/// Why something did not work. Whatever an app can meet is one of these, and `unexpected` is the last resort. The web
/// sender has the same list (apps/web/src/contrail/error.ts).
public struct ShareFailure: Error, Equatable, Sendable {
    public enum Reason: String, Sendable, CaseIterable {
        // Getting to the display
        case badLink, linkChanged, badCode, codeUnknown, tooManyCodes, sameNetworkOnly, offline, noConnection, siteBusy
        case timeout, forgotten, wrongDevice, crowded, outOfDate
        // Being let in
        case declined, noAnswer, notAllowed, wrongNumber, tooManyNumbers, codeReplaced, visitOver, switchedOff
        // Showing something
        case busy, notSupported, nothingOn, badAddress, loadFailed, format, protected, fileGone, noPath, connectionLost
        // This device
        case screenBlocked, screenFailed, cameraBlocked, cameraFailed, networkBlocked, noDisplay, cancelled
        case unexpected
    }

    public var reason: Reason
    /// Seconds until it is worth trying again.
    public var retryAfter: Int64?
    /// With `busy`: who is showing something, and the cast to replace.
    public var owner: String?
    public var sid: String?
    /// With reasons about a site: its name.
    public var site: String?
    /// With `notSupported`: what was asked for.
    public var mode: CastMode?
    /// Plain English, for logs.
    public var detail: String?

    public init(
        _ reason: Reason, retryAfter: Int64? = nil, owner: String? = nil, sid: String? = nil, site: String? = nil,
        mode: CastMode? = nil, detail: String? = nil
    ) {
        self.reason = reason
        self.retryAfter = retryAfter
        self.owner = owner
        self.sid = sid
        self.site = site
        self.mode = mode
        self.detail = detail
    }

    public static func from(_ error: any Error) -> ShareFailure {
        if let failure = error as? ShareFailure { return failure }
        if error is CancellationError { return ShareFailure(.cancelled) }
        return ShareFailure(.unexpected, detail: "\(error)")
    }

    init(_ ending: LinkFailure, wasScanned: Bool) {
        self = switch ending {
        case .badCode: .init(wasScanned ? .linkChanged : .badCode)
        case .rateLimited(let retryAfter): .init(.tooManyCodes, retryAfter: retryAfter)
        case .unpaired: .init(.forgotten)
        case .denied(let reason):
            switch reason {
            case .timeout: .init(.noAnswer)
            case .policy: .init(.notAllowed)
            case .wrongNumber: .init(.tooManyNumbers)
            case .expired: .init(.codeReplaced)
            default: .init(.declined)
            }
        case .offline: .init(.offline)
        case .relay: .init(.noConnection)
        case .timeout: .init(.timeout)
        case .busy: .init(.crowded)
        case .unsupported: .init(.outOfDate)
        case .identity: .init(.wrongDevice)
        case .closed(let reason):
            switch reason {
            case .expired: .init(.visitOver)
            case .forgotten: .init(.forgotten)
            default: .init(.switchedOff)
            }
        }
    }

    init(_ failure: CommandFailure) {
        self = switch failure {
        case .refused(let code, let detail, let retryAfter, let owner):
            .init(Self.reason(code), retryAfter: retryAfter, owner: owner, detail: detail)
        case .noAnswer: .init(.timeout)
        case .tooLong: .init(.unexpected, detail: "too long to be sent")
        case .linkEnded: .init(.unexpected, detail: "the link has ended")
        }
    }

    static func reason(_ code: ErrorCode) -> Reason {
        switch code {
        case .busy: .busy
        case .notSupported: .notSupported
        case .unsupported: .outOfDate
        case .noSession: .nothingOn
        case .wrongNumber: .wrongNumber
        case .loadFailed: .loadFailed
        case .format: .format
        case .drm: .protected
        case .rtcFailed: .noPath
        default: .unexpected
        }
    }
}
