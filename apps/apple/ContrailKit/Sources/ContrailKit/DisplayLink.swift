import ContrailCore
import Foundation
import Observation

/// One conversation with one display: being let in, what it can do, what it is doing, and what we show on it.
@MainActor @Observable
public final class DisplayLink: Identifiable {
    public enum Approval: Equatable, Sendable {
        case waiting
        /// The display asks about somebody else first.
        case queued
        /// The display asks. With `number`, the person types what it shows.
        case asking(number: Bool, until: Date)
        case accepted(remembered: Bool)
    }

    /// What this device shows there.
    public struct Mine: Equatable, Sendable {
        public var sid: String
        public var mode: CastMode
        /// A mirror that stands still: nobody sees what happens here.
        public var isHeld = false
        /// It is sent by another part of this app, such as the extension that sends the screen of an iPhone.
        public var isElsewhere = false
    }

    public enum End: Equatable, Sendable {
        case done
        case replaced(by: String?)
        case stopped
        case finished
        case failed(ShareFailure)
    }

    /// The device ID of the display.
    public let id: String
    public private(set) var name: String?
    public private(set) var kind = DeviceKind.display
    public private(set) var approval = Approval.waiting
    public private(set) var capabilities: Capabilities?
    public private(set) var status: CastStatus?
    public private(set) var statusAt = Date()
    public private(set) var mine: Mine?
    /// What is on the display, without what we have just taken away.
    public var session: SessionInfo? { status?.session.flatMap { $0.sid == dropped ? nil : $0 } }
    /// Whether the connection is there right now. It comes back by itself.
    public private(set) var isConnected = true
    /// Why the conversation is over. Nothing while it goes on.
    public private(set) var ended: ShareFailure?

    @ObservationIgnored var saved: ((StoredPairing) -> Void)?
    @ObservationIgnored var forgotten: ((String) -> Void)?
    /// Told when the conversation is over, whoever ended it.
    @ObservationIgnored var closed: (() -> Void)?
    /// Told when what we show has ended.
    @ObservationIgnored public var castEnded: ((End) -> Void)?

    private let engine: SenderEngine
    private let me: String
    private let wasScanned: Bool
    /// It has no site, so without a way straight to it there is none.
    private let isOnlyNearby: Bool
    private var reached: [CheckedContinuation<Void, any Error>] = []
    private var letIn: [CheckedContinuation<Void, any Error>] = []
    private var waiting: [Int64: CheckedContinuation<Answer, any Error>] = [:]
    private var servers: [CheckedContinuation<(servers: [IceServer], ttl: Int64), Never>] = []
    private var showing: Showing?
    /// What we have just ended. The display may still speak of it for a moment.
    private var dropped: String?
    private var hasBeenReached = false
    private var isOnline: Bool?
    private var nextFile: Int64 = 1

    @MainActor
    private final class Showing {
        let sid = newSessionId()
        let mode: CastMode
        var link: MediaLink?
        /// Whether the display has agreed to it, and whether it can be seen.
        var isOpen = false, isUp = false
        /// Told when it cannot go on before it was up.
        var broke: ((ShareFailure) -> Void)?
        /// Given when the display plays it.
        let seen = Signal()
        init(_ mode: CastMode) { self.mode = mode }
    }

    init(
        identity: Data, profile: DeviceProfile, target: LinkTarget, receiver: String, name: String?, isOnlyNearby: Bool, wire: any Wire
    ) throws {
        id = receiver
        self.name = name
        self.isOnlyNearby = isOnlyNearby
        me = try deviceId(identity: identity)
        wasScanned = if case .link = target { true } else { false }
        engine = try SenderEngine(identity: identity, profile: profile, target: target, wire: wire)
        engine.heard = { [weak self] news in self?.heard(news) }
    }

    // MARK: Connecting

    /// Finds the display and proves that the code is right. With `holds`, the display asks nobody anything until
    /// `proceed`.
    func reach(holds: Bool) async throws {
        if holds { engine.run { link, _ in link.hold() } }
        engine.start()
        let late = Alarm()
        defer { late.cancel() }
        late.set(after: 20_000) { [weak self] in
            guard let self else { return }
            // The core looks for a display that it knows for as long as it takes. A person does not.
            close(ShareFailure(isOnline == nil ? isOnlyNearby ? .sameNetworkOnly : .noConnection : isOnline == true ? .timeout : .offline))
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            if let ended { continuation.resume(throwing: ended) }
            else if hasBeenReached { continuation.resume() }
            else { reached.append(continuation) }
        }
    }

    public func proceed() { engine.run { link, now in link.proceed(now: now) } }

    /// Waits until the display has let this device in and has said what it can do.
    public func untilReady() async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            if let ended { continuation.resume(throwing: ended) }
            else if capabilities != nil { continuation.resume() }
            else { letIn.append(continuation) }
        }
    }

    /// What this device is called, from now on.
    func rename(_ name: String) { engine.run { link, now in link.rename(now: now, name: name) } }

    public func answer(number: String) async throws { _ = try await request(.sendNumber(number: number)) }

    /// The network is back, or the app has come to the front.
    public func hurry(addresses: [String]? = nil) {
        engine.run { link, now in
            if let addresses { link.setAddresses(now: now, addresses: addresses) }
            link.hurry(now: now)
        }
    }

    #if DEBUG
    /// Another media connection in place of the one that is there, as after a broken network.
    func reconnect() { showing?.link?.renew() }
    #endif

    /// Leaves. What comes from this device ends, and a cast from an address goes on.
    public func leave() {
        if let showing, showing.mode != .url { finish(showing, .done, tellsDisplay: true) }
        close(ShareFailure(.cancelled))
    }

    /// Leaves for good: the display forgets this device.
    func forget() { engine.run { link, now in link.forget(now: now) } }

    private func close(_ reason: ShareFailure) {
        guard ended == nil else { return }
        over(reason)
        engine.close()
    }

    // MARK: Showing something

    /// Plays or shows what is at an address.
    public func play(address: String, title: String? = nil, takeover: String? = nil) async throws {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              url.host()?.isEmpty == false, text.utf8.count <= 8_192 else { throw ShareFailure(.badAddress) }
        let showing = try await begin(.url, title: title, takeover: takeover)
        try await whileStarting(showing) {
            _ = try await self.request(.load(media: MediaRequest(sid: showing.sid, source: .url(url: text), title: title)))
        }
    }

    /// Sends a live picture. `peer` puts it on a connection.
    public func mirror(
        title: String? = nil, takeover: String? = nil, peer: @escaping @MainActor ([IceServer], Capabilities) throws -> any Peer
    ) async throws {
        let showing = try await begin(.mirror, title: title, takeover: takeover)
        let capabilities = capabilities!
        let link = MediaLink(sid: showing.sid, link: self) { try peer($0, capabilities) } failed: { [weak self, weak showing] in
            if let self, let showing { broke(showing, $0) }
        }
        showing.link = link
        try await whileStarting(showing) {
            await link.start()
            await showing.seen.wait()
        }
    }

    /// Plays a file of this device. `peer` answers what the display asks for over its data channel.
    public func play(
        file: FileOffer, takeover: String? = nil, peer: @escaping @MainActor ([IceServer], Int64) throws -> any Peer
    ) async throws {
        let showing = try await begin(.file, title: Address.withoutEnding(file.name), takeover: takeover)
        let number = nextFile
        nextFile += 1
        let link = MediaLink(sid: showing.sid, link: self) { try peer($0, number) } failed: { [weak self, weak showing] in
            if let self, let showing { broke(showing, $0) }
        }
        showing.link = link
        try await whileStarting(showing) {
            async let connected: Void = link.start()
            _ = try await self.request(.load(media: MediaRequest(
                sid: showing.sid, source: .file(id: number, name: file.name, size: file.size), mime: file.mime, title: Address.withoutEnding(file.name)
            )))
            await connected
        }
    }

    public struct FileOffer: Sendable {
        public var name: String
        public var size: Int64
        public var mime: String?
        public init(name: String, size: Int64, mime: String?) {
            self.name = String(name.prefix(200))
            self.size = size
            self.mime = mime
        }
    }

    // MARK: Controls

    /// Goes on, or stands still. A mirror keeps its last picture there.
    public func setPaused(_ isPaused: Bool) async throws {
        if let link = showing?.link, mine?.mode == .mirror {
            link.hold(isPaused)
            mine?.isHeld = isPaused
        } else {
            _ = try await request(isPaused ? .pause() : .play())
        }
    }

    public func seek(to position: Int64) async throws { _ = try await request(.seek(position: max(0, position))) }

    public func setVolume(level: Int? = nil, isMuted: Bool? = nil) async throws {
        _ = try await request(.setVolume(level: level.map { Int32(min(100, max(0, $0))) }, muted: isMuted))
    }

    public func stop() async throws {
        if let showing { finish(showing, .done, tellsDisplay: true) } else { _ = try await request(.stop()) }
    }

    /// Where the media is right now, in milliseconds.
    public func position(at date: Date = Date()) -> Int64 {
        guard let media = status?.media else { return 0 }
        guard status?.state == .playing, !media.live else { return media.position }
        let now = media.position + Int64(max(0, date.timeIntervalSince(statusAt)) * 1_000)
        return min(now, media.duration ?? now)
    }

    // MARK: Requests

    func request(_ command: Command) async throws -> Answer {
        if let ended { throw ended }
        return try await withCheckedThrowingContinuation { continuation in
            do {
                // The core carries it out after this, so the answer cannot come before the entry is there.
                try engine.run { link, now in waiting[try link.send(now: now, command: command)] = continuation }
            } catch {
                continuation.resume(throwing: ShareFailure.from(error))
            }
        }
    }

    /// Sends something whose answer nobody waits for.
    func tell(_ command: Command) {
        engine.run { link, now in _ = try? link.send(now: now, command: command) }
    }

    func iceServers() async -> (servers: [IceServer], ttl: Int64) {
        if ended != nil { return ([], 0) }
        return await withCheckedContinuation { continuation in
            servers.append(continuation)
            if servers.count == 1 { engine.run { link, now in link.fetchIceServers(now: now) } }
        }
    }

    // MARK: A cast of our own

    private func begin(_ mode: CastMode, title: String?, takeover: String?) async throws -> Showing {
        try await untilReady()
        guard capabilities?.modes.contains(mode) == true else { throw ShareFailure(.notSupported, mode: mode) }
        if let showing { drop(showing) }
        let showing = Showing(mode)
        self.showing = showing
        do {
            _ = try await request(.openSession(sid: showing.sid, mode: mode, takeover: takeover, title: title))
        } catch {
            if self.showing === showing { self.showing = nil }
            throw explain(.from(error), mode)
        }
        // Something newer was started while the display was thinking.
        guard self.showing === showing else {
            tell(.closeSession(sid: showing.sid))
            throw ShareFailure(.cancelled)
        }
        showing.isOpen = true
        return showing
    }

    /// Waits for a start to finish, or for whatever makes it pointless.
    private func whileStarting(_ showing: Showing, _ work: @escaping @MainActor () async throws -> Void) async throws {
        do {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                var isWaiting = true
                @MainActor func settle(_ result: Result<Void, any Error>) {
                    guard isWaiting else { return }
                    isWaiting = false
                    showing.broke = nil
                    continuation.resume(with: result)
                }
                showing.broke = { settle(.failure($0)) }
                Task { @MainActor in
                    do {
                        try await work()
                        settle(.success(()))
                    } catch {
                        settle(.failure(error))
                    }
                }
            }
        } catch {
            let failure = explain(.from(error), showing.mode)
            if self.showing === showing {
                drop(showing)
                tell(.closeSession(sid: showing.sid))
            }
            throw failure
        }
        guard self.showing === showing else { throw ShareFailure(.cancelled) }
        showing.isUp = true
        mine = Mine(sid: showing.sid, mode: showing.mode)
    }

    private func explain(_ failure: ShareFailure, _ mode: CastMode) -> ShareFailure {
        var failure = failure
        if failure.reason == .notSupported { failure.mode = mode }
        if failure.reason == .busy, let session = status?.session {
            failure.owner = failure.owner ?? session.ownerName
            failure.sid = session.sid
        }
        return failure
    }

    /// The media connection failed, before or after the picture was up.
    private func broke(_ showing: Showing, _ failure: ShareFailure) {
        if let broke = showing.broke { return broke(failure) }
        if self.showing === showing { finish(showing, .failed(failure), tellsDisplay: true) }
    }

    private func finish(_ showing: Showing, _ end: End, tellsDisplay: Bool) {
        let broke = showing.broke
        drop(showing)
        if tellsDisplay { tell(.closeSession(sid: showing.sid)) }
        if let broke {
            if case .failed(let failure) = end { broke(failure) } else { broke(ShareFailure(.cancelled)) }
        } else {
            castEnded?(end)
        }
    }

    private func drop(_ showing: Showing) {
        showing.link?.stop()
        showing.seen.give()
        if self.showing === showing {
            self.showing = nil
            mine = nil
            dropped = showing.sid
        }
    }

    // MARK: What the core says

    private func heard(_ news: SenderEngine.News) {
        switch news {
        case .save(let pairing): saved?(pairing)
        case .forget(let receiver): forgotten?(receiver)
        case .event(let event): heard(event)
        }
    }

    private func heard(_ event: SenderEvent) {
        switch event {
        case .phaseChanged(let phase):
            switch phase {
            case .reached, .waitingForApproval, .ready:
                hasBeenReached = true
                for waiting in reached { waiting.resume() }
                reached = []
                isConnected = true
            case .reconnecting: isConnected = false
            case .connecting, .ended: break
            }
        case .presenceChanged(let online): isOnline = online
        case .receiverInfo(let info):
            name = info.name
            kind = info.kind
        case .approvalChanged(let state):
            switch state {
            case .pending(let method?, let timeout):
                approval = .asking(number: method == .number, until: Date(timeIntervalSinceNow: Double(timeout ?? 60)))
            case .pending(nil, _): approval = .queued
            case .accepted(let remember): approval = .accepted(remembered: remember)
            // The link ends as well, and says why.
            case .denied: break
            }
        case .capabilitiesChanged(let capabilities):
            self.capabilities = capabilities
            for waiting in letIn { waiting.resume() }
            letIn = []
        case .statusChanged(let status): changed(status)
        case .sessionClosed(let sid, let reason):
            guard let showing, showing.sid == sid else { return }
            let end: End = switch reason {
            case .done: .done
            case .ended: .finished
            case .replaced: .replaced(by: status?.session.flatMap { $0.owner == me ? nil : $0.ownerName })
            case .error: .failed(status?.problem.map { ShareFailure(ShareFailure.reason($0.code), detail: $0.detail) } ?? ShareFailure(.unexpected))
            default: .stopped
            }
            finish(showing, end, tellsDisplay: false)
        case .commandDone(let id, let answer): waiting.removeValue(forKey: id)?.resume(returning: answer)
        case .commandFailed(let id, let failure): waiting.removeValue(forKey: id)?.resume(throwing: ShareFailure(failure))
        case .remoteCandidate(let candidate): showing?.link?.remote(candidate)
        case .iceServersReady(let servers, let ttl):
            for waiting in self.servers { waiting.resume(returning: (servers, ttl)) }
            self.servers = []
        case .ended(let failure):
            var failure = ShareFailure(failure, wasScanned: wasScanned)
            if isOnlyNearby, !hasBeenReached, [.noConnection, .offline].contains(failure.reason) { failure.reason = .sameNetworkOnly }
            over(failure)
        case .routeChanged, .relayToken: break
        }
    }

    private func changed(_ status: CastStatus) {
        self.status = status
        statusAt = Date()
        if let showing, showing.isOpen {
            if status.session?.sid != showing.sid {
                // It ended while we were away.
                let by = status.session.flatMap { $0.owner == me ? nil : $0.ownerName }
                return finish(showing, by == nil ? .finished : .replaced(by: by), tellsDisplay: false)
            }
            if status.state == .playing { showing.seen.give() }
            if status.state == .error {
                var failure = ShareFailure(status.problem.map { ShareFailure.reason($0.code) } ?? .unexpected, detail: status.problem?.detail)
                if failure.reason == .noPath, showing.isUp { failure.reason = .connectionLost }
                return finish(showing, .failed(failure), tellsDisplay: false)
            }
        } else if showing == nil {
            // A cast from an address goes on without us, so it may be ours from before. The screen of an iPhone has a way of its
            // own to the display.
            if let session = status.session, session.owner == me, session.sid != dropped {
                if mine?.sid != session.sid { mine = Mine(sid: session.sid, mode: session.mode, isElsewhere: session.mode != .url) }
            } else if mine != nil {
                mine = nil
            }
        }
    }

    private func over(_ failure: ShareFailure) {
        guard ended == nil else { return }
        ended = failure
        isConnected = false
        if let showing { finish(showing, .failed(failure), tellsDisplay: false) }
        mine = nil
        for waiting in reached + letIn { waiting.resume(throwing: failure) }
        for waiting in waiting.values { waiting.resume(throwing: failure) }
        for waiting in servers { waiting.resume(returning: ([], 0)) }
        (reached, letIn, servers) = ([], [], [])
        waiting = [:]
        closed?()
    }
}
