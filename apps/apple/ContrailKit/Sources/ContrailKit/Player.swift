import ContrailCore
import Foundation

/// What a player is told to load.
public struct LoadRequest: Sendable, Equatable {
    public var source: MediaSource
    public var mime: String?
    public var startAt: Int64
    public var paused: Bool
    public var isPicture: Bool
}

public struct Progress: Sendable, Equatable {
    public var position: Int64 = 0
    public var duration: Int64?
    public var isLive = false
    public var canSeek = false

    public init(position: Int64 = 0, duration: Int64? = nil, isLive: Bool = false, canSeek: Bool = false) {
        self.position = position
        self.duration = duration
        self.isLive = isLive
        self.canSeek = canSeek
    }
}

public enum PlayerFailure: Sendable {
    case load, format, protected, connection
}

/// What a player tells the receiver.
public enum PlayerEvent: Sendable {
    case answer(generation: Int64, sdp: String)
    case refused(generation: Int64, detail: String)
    /// A candidate of our own for the offer with this number. An empty one means there are no more.
    case candidate(generation: Int64, candidate: String, mid: String?, mline: Int32?)
    case connected(Bool)
    /// Data is coming in, however slowly.
    case data
    case firstPicture
    /// There is sound and nothing to look at.
    case noPicture
    case loading, buffering, playing, paused
    case progress(Progress)
    case ended
    case failed(PlayerFailure, String)
}

/// Plays one cast after another. It knows nothing about the protocol.
@MainActor
public protocol CastPlayer: AnyObject {
    var heard: ((PlayerEvent) -> Void)? { get set }

    /// A new cast begins, and whatever was playing stops.
    func begin()
    func load(_ request: LoadRequest)
    func play()
    func pause()
    func seek(to position: Int64)
    func setVolume(_ volume: VolumeLevel)
    func offer(_ offer: RtcDescription, servers: [IceServer])
    func add(_ candidate: RtcCandidate)
    /// Stops for good. The last picture may stay until `forget`.
    func stop()
    /// Lets the last picture go.
    func forget()
}
