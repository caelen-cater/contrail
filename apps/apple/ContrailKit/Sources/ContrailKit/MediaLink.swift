import ContrailCore
import Foundation

public enum PeerState: Sendable { case connecting, connected, disconnected, failed }

/// One WebRTC connection that sends. The one in ContrailMedia is Google's, and tests have one of their own.
@MainActor
public protocol Peer: AnyObject {
    var changed: ((PeerState) -> Void)? { get set }
    /// A candidate of our own, with the name and the number of its section. An empty one means there are no more.
    var found: ((String, String?, Int32?) -> Void)? { get set }

    /// Makes the offer and begins to look for candidates.
    func offer() async throws -> String
    func accept(answer: String) async throws
    func add(candidate: String, mid: String?, mline: Int32?)
    /// Whether the connection goes through a server in between, whose permission runs out.
    func usesServer() async -> Bool
    /// The display keeps the last picture while nothing is sent.
    func hold(_ isHeld: Bool)
    func close()
}

/// The media connection of a mirror or a file cast: a new one takes over when the old one breaks (PROTOCOL.md,
/// section 12).
@MainActor
final class MediaLink {
    /// How long a broken connection gets to mend itself before a new one is made.
    private static let mend: Int64 = 3_000

    private let sid: String
    private let link: DisplayLink
    private let make: @MainActor ([IceServer]) throws -> any Peer
    private let failed: (ShareFailure) -> Void
    private var peer: (any Peer)?
    private var generation: Int64 = 0
    private var hasAnswer = false
    private var held: [RtcCandidate] = []
    private var isOffering = false, offersAgain = false, wasUp = false, isOver = false, isHeld = false
    private let alarm = Alarm(), credentials = Alarm()

    init(
        sid: String, link: DisplayLink, make: @escaping @MainActor ([IceServer]) throws -> any Peer,
        failed: @escaping (ShareFailure) -> Void
    ) {
        self.sid = sid
        self.link = link
        self.make = make
        self.failed = failed
    }

    func start() async { await offer() }

    func stop() {
        isOver = true
        alarm.cancel()
        credentials.cancel()
        peer?.close()
        peer = nil
    }

    func hold(_ isHeld: Bool) {
        self.isHeld = isHeld
        peer?.hold(isHeld)
    }

    private func offer() async {
        if isOver { return }
        // The last offer has to be answered first. Then this one goes out.
        if isOffering {
            offersAgain = true
            return
        }
        isOffering = true
        offersAgain = false
        let ice = await link.iceServers()
        guard !isOver else { return }
        peer?.close()
        generation += 1
        hasAnswer = false
        held = []
        let number = generation
        do {
            let peer = try make(ice.servers)
            self.peer = peer
            if isHeld { peer.hold(true) }
            // What it finds before the offer is out would belong to nothing yet.
            var early: [(String, String?, Int32?)]? = []
            peer.found = { [weak self] candidate, mid, mline in
                if early != nil { early?.append((candidate, mid, mline)) } else { self?.tell(number, candidate, mid, mline) }
            }
            peer.changed = { [weak self, weak peer] state in
                if let self, let peer, peer === self.peer { changed(state) }
            }
            let sdp = try await peer.offer()
            async let answered = link.request(.offerRtc(offer: RtcDescription(sid: sid, generation: number, sdp: sdp)))
            await Task.yield()
            for (candidate, mid, mline) in early ?? [] { tell(number, candidate, mid, mline) }
            early = nil
            let answer = try await answered
            if peer === self.peer, !isOver, case .rtc(let description) = answer {
                try await peer.accept(answer: description.sdp)
                hasAnswer = true
                for candidate in held { add(candidate) }
                held = []
                renewLater(ice.ttl)
            }
        } catch {
            if generation == number, !isOver { fail(.from(error)) }
        }
        isOffering = false
        if offersAgain { await offer() }
    }

    private func tell(_ generation: Int64, _ candidate: String, _ mid: String?, _ mline: Int32?) {
        guard generation == self.generation, !isOver else { return }
        link.tell(.addCandidate(candidate: RtcCandidate(
            sid: sid, generation: generation, candidate: candidate, sdpMid: mid, sdpMlineIndex: mline
        )))
    }

    func remote(_ candidate: RtcCandidate) {
        guard candidate.sid == sid, candidate.generation == generation else { return }
        if hasAnswer { add(candidate) } else { held.append(candidate) }
    }

    private func add(_ candidate: RtcCandidate) {
        if !candidate.candidate.isEmpty {
            peer?.add(candidate: candidate.candidate, mid: candidate.sdpMid, mline: candidate.sdpMlineIndex)
        }
    }

    private func changed(_ state: PeerState) {
        alarm.cancel()
        switch state {
        case .connecting: break
        case .connected: wasUp = true
        case .disconnected: alarm.set(after: Self.mend) { [weak self] in self?.renew() }
        case .failed: if wasUp { renew() } else { fail(ShareFailure(.noPath)) }
        }
    }

    /// Another connection for the same cast, with fresh credentials.
    func renew() { Task { await offer() } }

    /// The permission of a server in between runs out during a long cast.
    private func renewLater(_ ttl: Int64) {
        guard ttl > 0 else { return credentials.cancel() }
        credentials.set(after: ttl * 750) { [weak self] in
            Task { @MainActor in
                if let self, await self.peer?.usesServer() == true { self.renew() }
            }
        }
    }

    private func fail(_ failure: ShareFailure) {
        guard !isOver else { return }
        stop()
        // A display that has gone without a word does not answer the offer of a new connection either.
        failed(wasUp && [.noPath, .timeout].contains(failure.reason) ? ShareFailure(.connectionLost, detail: failure.detail) : failure)
    }
}
