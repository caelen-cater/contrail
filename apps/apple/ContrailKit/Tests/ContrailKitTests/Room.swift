import ContrailCore
import Foundation
@testable import ContrailKit

/// A display and any number of senders in one process, with sockets made of nothing but calls.
@MainActor
final class Room {
    let display: DisplayModel
    let player = FakePlayer()
    let displayVault = MemoryVault()
    private var ends: [Int64: (LoopWire, Int64)] = [:]
    private let displayWire = LoopWire()
    /// The display neither hears nor says anything, and nobody is told.
    var isSilent = false

    init(_ change: (inout DisplaySettings) -> Void = { _ in }) {
        let profile = DeviceProfile(name: "Kitchen TV", kind: .tv, app: "test/1", capabilities: Capabilities(
            modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)],
            audio: ["opus"], volume: true
        ))
        let wire = displayWire
        display = DisplayModel(profile: profile, player: player, vault: displayVault, drawer: Drawer(nil)) { wire }
        display.change {
            $0.site = ""
            change(&$0)
        }
        display.listens(at: ["10.0.0.7:27272"])
        wire.onSend = { [weak self] socket, message in
            guard let self, !isSilent, let (there, id) = ends[socket] else { return }
            there.hear(message, on: id)
        }
        wire.onClose = { [weak self] socket, code in
            if let (there, id) = self?.ends.removeValue(forKey: socket) { there.hear(.closed(id, code)) }
        }
        display.start()
    }

    /// What the display says on its network.
    func announcement(_ id: String, name: String = "Kitchen TV", half: String? = nil) -> DiscoveredReceiver {
        DiscoveredReceiver(
            receiver: id, name: name, fingerprint: nil, protocols: [1], compatible: true, modes: [.url], relay: nil,
            publicHalf: half, addresses: ["10.0.0.7:27272"]
        )
    }

    /// Somebody who sends. Their sockets lead straight to the display.
    /// - Parameter ask: what the site answers. Nothing, unless a test says otherwise.
    func sender(_ name: String, vault: MemoryVault = MemoryVault(), ask: @escaping @MainActor (HttpRequest) async -> HttpResponse? = { _ in nil }) -> SenderModel {
        SenderModel(
            profile: DeviceProfile(name: name, kind: .laptop, app: "test/1", capabilities: Capabilities(modes: [.url, .mirror, .file])),
            vault: vault, drawer: Drawer(nil), ask: ask
        ) { [self] in wire() }
    }

    private func wire() -> LoopWire {
        let wire = LoopWire()
        var there: [Int64: Int64] = [:]
        wire.onOpen = { [weak self, weak wire] socket, _ in
            guard let self, let wire, let id = display.acceptDirect() else { return }
            there[socket] = id
            ends[id] = (wire, socket)
            wire.hear(.opened(socket))
        }
        wire.onSend = { [weak self] socket, message in
            if let self, !isSilent, let id = there[socket] { displayWire.hear(message, on: id) }
        }
        wire.onClose = { [weak self] socket, code in
            guard let id = there.removeValue(forKey: socket) else { return }
            self?.ends[id] = nil
            self?.displayWire.hear(.closed(id, code))
        }
        return wire
    }

    /// The screen follows at once.
    func follow() { display.shows(display.phase.wants) }
}

@MainActor
final class LoopWire: Wire {
    var heard: (@MainActor (WireEvent) -> Void)?
    var onOpen: ((Int64, String) -> Void)?, onSend: ((Int64, WireMessage) -> Void)?, onClose: ((Int64, Int32) -> Void)?

    func hear(_ event: WireEvent) { Task { @MainActor in self.heard?(event) } }
    func hear(_ message: WireMessage, on socket: Int64) {
        switch message {
        case .binary(let data): hear(.binary(socket, data))
        case .text(let text): hear(.text(socket, text))
        }
    }
    func open(_ socket: Int64, url: String) { onOpen?(socket, url) }
    func send(_ socket: Int64, _ message: WireMessage) { onSend?(socket, message) }
    func close(_ socket: Int64, code: Int32) { onClose?(socket, code) }
    func fetch(_ request: HttpRequest) { hear(.answered(request.id, nil)) }
    func finish() {}
}

@MainActor
final class FakePlayer: CastPlayer {
    var heard: ((PlayerEvent) -> Void)?
    var log: [String] = []
    var offers: [RtcDescription] = []
    var candidates: [RtcCandidate] = []
    func begin() { log.append("begin") }
    func load(_ request: LoadRequest) {
        log.append("load")
        heard?(.progress(Progress(position: request.startAt, duration: 60_000, canSeek: true)))
        heard?(.firstPicture)
        heard?(request.paused ? .paused : .playing)
    }
    func play() { log.append("play"); heard?(.playing) }
    func pause() { log.append("pause"); heard?(.paused) }
    func seek(to position: Int64) {
        log.append("seek \(position)")
        heard?(.progress(Progress(position: position, duration: 60_000, canSeek: true)))
    }
    func setVolume(_ volume: VolumeLevel) { log.append("volume \(volume.level)") }
    func offer(_ offer: RtcDescription, servers: [IceServer]) {
        offers.append(offer)
        heard?(.answer(generation: offer.generation, sdp: "answer to \(offer.sdp)"))
        heard?(.candidate(generation: offer.generation, candidate: "candidate:theirs", mid: "0", mline: 0))
    }
    func add(_ candidate: RtcCandidate) { candidates.append(candidate) }
    func stop() { log.append("stop") }
    func forget() { log.append("forget") }
}

@MainActor
final class FakePeer: Peer {
    static var made: [FakePeer] = []
    var changed: ((PeerState) -> Void)?
    var found: ((String, String?, Int32?) -> Void)?
    var answer: String?
    var added: [String] = []
    var isClosed = false, isHeld = false
    init() { Self.made.append(self) }
    func offer() async throws -> String {
        found?("candidate:ours", "0", 0)
        return "offer \(Self.made.count)"
    }
    func accept(answer: String) async throws { self.answer = answer }
    func add(candidate: String, mid: String?, mline: Int32?) { added.append(candidate) }
    func usesServer() async -> Bool { false }
    func hold(_ isHeld: Bool) { self.isHeld = isHeld }
    func close() { isClosed = true }
}

struct TooLate: Error, CustomStringConvertible { let description: String }

@MainActor
func until(_ what: String, seconds: Double = 5, _ look: () -> Bool) async throws {
    let end = Date().addingTimeInterval(seconds)
    while !look() {
        if Date() > end { throw TooLate(description: "waited in vain for \(what)") }
        try await Task.sleep(for: .milliseconds(5))
    }
}
