// A receiver and its senders in one process, over sockets that exist only in memory,
// with a clock that the test turns. The Kotlin test does the same.

import ContrailCore
import Foundation

let address = "10.0.0.2:27272"
let movie = "https://example.com/film.mp4"

var failures = 0

func check(_ what: String, _ passed: Bool) {
    print("\(passed ? "ok    " : "FAILED") \(what)")
    if !passed { failures += 1 }
}

func problem(of call: () throws -> Void) -> ContrailError? {
    do {
        try call()
        return nil
    } catch {
        return error as? ContrailError
    }
}

func lookupProblem(_ response: HttpResponse?) -> LookupError? {
    do {
        _ = try readCodeLookup(response: response)
        return nil
    } catch {
        return error as? LookupError
    }
}

func profile(_ name: String, _ kind: DeviceKind, volume: Bool = false) -> DeviceProfile {
    DeviceProfile(
        name: name,
        kind: kind,
        app: "contrail-test/1",
        capabilities: Capabilities(
            modes: [.url, .mirror, .file],
            video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 30)],
            audio: ["opus"],
            volume: volume
        )
    )
}

final class Sender {
    let link: SenderLink
    /// The receiver's name for each of this sender's sockets.
    var wires: [Int64: Int64] = [:]
    var saved: StoredPairing?
    var forgotten: String?
    var status: CastStatus?
    var approval: ApprovalState?
    var failure: LinkFailure?
    var closed: [(String, CloseReason)] = []
    var candidates: [RtcCandidate] = []
    var answers: [Int64: Answer] = [:]
    var refusals: [Int64: CommandFailure] = [:]

    init(_ link: SenderLink) {
        self.link = link
    }

    func note(_ event: SenderEvent) {
        switch event {
        case .statusChanged(let status): self.status = status
        case .approvalChanged(let state): approval = state
        case .ended(let failure): self.failure = failure
        case .sessionClosed(let sid, let reason): closed.append((sid, reason))
        case .remoteCandidate(let candidate): candidates.append(candidate)
        case .commandDone(let id, let answer): answers[id] = answer
        case .commandFailed(let id, let failure): refusals[id] = failure
        default: break
        }
    }

    func refusal(_ id: Int64) -> (code: ErrorCode, owner: String?)? {
        guard case .refused(let code, _, _, let owner)? = refusals[id] else { return nil }
        return (code, owner)
    }
}

final class World {
    var now: Int64 = 1_000
    let identity: Data
    let receiver: Receiver
    var state: Data?
    var senders: [Sender] = []
    var orders: [PlayerOrder] = []

    init(identity: Data, state: Data? = nil) throws {
        self.identity = identity
        self.state = state
        let settings = defaultSettings()
        receiver = try Receiver(
            identity: identity,
            profile: profile("Kitchen TV", .tv, volume: true),
            settings: ReceiverSettings(
                relay: nil,
                policy: settings.policy,
                addresses: [address],
                volume: settings.volume
            ),
            state: state,
            now: now,
            wallClock: 1_790_000_000_000
        )
    }

    func connect(_ name: String, _ target: LinkTarget, identity: Data = newIdentity()) throws -> Sender {
        let sender = Sender(try SenderLink(identity: identity, profile: profile(name, .phone), target: target, now: now))
        senders.append(sender)
        settle()
        return sender
    }

    func ask(_ sender: Sender, _ command: Command) throws -> Int64 {
        let id = try sender.link.send(now: now, command: command)
        settle()
        return id
    }

    func report(_ state: PlayerState, load: Int64, position: Int64) {
        receiver.player(now: now, report: PlayerReport(load: load, state: state, position: position, duration: 60_000))
        settle()
    }

    /// Carries out what everyone wants until nobody wants anything.
    func settle() {
        var busy = true
        while busy {
            busy = false
            while let output = receiver.poll() {
                carryOut(output)
                busy = true
            }
            for sender in senders {
                while let output = sender.link.poll() {
                    carryOut(output, for: sender)
                    busy = true
                }
            }
        }
    }

    func advance(by time: Int64) {
        let end = now + time
        while let due = (senders.compactMap { $0.link.deadline() } + [receiver.deadline()].compactMap { $0 }).min(), due <= end {
            now = max(now, due)
            receiver.tick(now: now)
            senders.forEach { $0.link.tick(now: now) }
            settle()
        }
        now = end
    }

    private func carryOut(_ output: ReceiverOutput) {
        switch output {
        case .sendBinary(let socket, let data):
            if let (sender, own) = find(socket) { sender.link.binary(now: now, socket: own, data: data) }
        case .sendText(let socket, let text):
            if let (sender, own) = find(socket) { sender.link.text(now: now, socket: own, text: text) }
        case .close(let socket, let code):
            if let (sender, own) = find(socket) {
                sender.wires[own] = nil
                sender.link.closed(now: now, socket: own, code: code)
            }
        case .store(let state):
            self.state = state
        case .event(.player(let order)):
            orders.append(order)
        case .event:
            break
        case .open, .http:
            check("a receiver without a relay asks for nothing", false)
        }
    }

    private func carryOut(_ output: SenderOutput, for sender: Sender) {
        switch output {
        case .open(let socket, let url):
            if url != "ws://\(address)/v1/ws" { check("a sender opens \(url)", false) }
            sender.wires[socket] = receiver.acceptDirect(now: now)
            sender.link.opened(now: now, socket: socket)
        case .sendBinary(let socket, let data):
            if let theirs = sender.wires[socket] { receiver.binary(now: now, socket: theirs, data: data) }
        case .sendText(let socket, let text):
            if let theirs = sender.wires[socket] { receiver.text(now: now, socket: theirs, text: text) }
        case .close(let socket, let code):
            if let theirs = sender.wires.removeValue(forKey: socket) { receiver.closed(now: now, socket: theirs, code: code) }
        case .http(let request):
            sender.link.httpDone(now: now, id: request.id, response: nil)
        case .save(let pairing):
            sender.saved = pairing
        case .forget(let receiver):
            sender.forgotten = receiver
        case .event(let event):
            sender.note(event)
        }
    }

    private func find(_ socket: Int64) -> (Sender, Int64)? {
        for sender in senders {
            if let own = sender.wires.first(where: { $0.value == socket })?.key { return (sender, own) }
        }
        return nil
    }
}

func withoutAnEngine() throws {
    let identity = newIdentity()
    let id = try deviceId(identity: identity)
    check("keys give a device ID", id.count == 20)
    check("damaged keys are a typed error", problem { _ = try deviceId(identity: Data([1, 2])) } == .DamagedIdentity)

    let code = try readCode(code: "k7-4m9x")
    check("a typed code is read as people type it", code == CodeInfo(publicHalf: "K7", display: "K7 4M9X", length: 6))
    let typo = problem { _ = try readCode(code: "K7 4MOX") }
    check("a typo is named", typo == .InvalidCode(problem: .neverUsed(character: "O")))

    let lookup = try codeLookup(code: "K7 4M9X", relay: "contrail.sh")
    check("a lookup holds half of the code", lookup.method == "GET" && lookup.url == "https://contrail.sh/v1/pair/code/K7")
    let found = HttpResponse(status: 200, body: Data(#"{"deviceId":"mfrggzdfmztwq2lknnwg"}"#.utf8))
    check("a lookup finds a receiver", try readCodeLookup(response: found) == "mfrggzdfmztwq2lknnwg")
    let limited = HttpResponse(status: 429, retryAfter: 7, body: Data())
    check("a lookup says how long to wait", lookupProblem(limited) == .RateLimited(retryAfter: 7))
    check("no answer is an error", lookupProblem(nil) == .Failed)

    let about = Data(#"{"software":"x/1","protocol":[1],"host":"contrail.sh","features":["turn"],"codeLength":6}"#.utf8)
    check("a relay says how long its codes are", readRelayInfo(response: HttpResponse(status: 200, body: about))?.codeLength == 6)
    check("a relay address has one form", try readRelayAddress(text: "https://Contrail.sh:443").address == "contrail.sh")

    let read = FileRequest.read(id: 7, file: 1, offset: 65_536, length: 1_024)
    check("a file request survives the trip", try readFileRequest(data: encodeFileRequest(request: read)) == read)
    let reply = FileReply.data(id: 7, data: Data([1, 2, 3]))
    check("a file reply survives the trip", try readFileReply(data: encodeFileReply(reply: reply)) == reply)
    check("a damaged file request is a typed error", problem { _ = try readFileRequest(data: Data([1])) } == .InvalidFileMessage)
}

func conversation() throws {
    let world = try World(identity: newIdentity())
    let receiver = world.receiver
    world.settle()
    receiver.input()

    guard let url = receiver.offer().url, let code = receiver.offer().code else {
        return check("the receiver shows a link and a code", false)
    }
    let link = try readLink(link: url)
    check("the receiver shows a link to itself", link == LinkInfo(receiver: receiver.deviceId(), relay: nil, addresses: [address]))
    check("the link has a form that opens the app", try appLink(link: url).hasPrefix("contrail://c/"))
    let advertisement = receiver.advertisement()
    let nearby = readDiscovered(instance: advertisement.instance, txt: advertisement.txt, addresses: [address])
    check("the receiver is found nearby", nearby?.receiver == receiver.deviceId() && nearby?.name == "Kitchen TV" && nearby?.compatible == true)
    check("the code finds it too", try nearby?.publicHalf == readCode(code: code).publicHalf)

    let adaKeys = newIdentity()
    let ada = try world.connect("Ada's phone", .link(link: url), identity: adaKeys)
    let prompt = receiver.prompt()
    check("a scanned link brings up a prompt", prompt?.name == "Ada's phone" && prompt?.method == .screen)
    check("the sender waits for it", ada.link.phase() == .waitingForApproval)
    let id = prompt?.id ?? 0
    check("an answer to another prompt is refused", !receiver.answer(now: world.now, id: id + 1, allow: true))
    _ = receiver.answer(now: world.now, id: id, allow: true, remember: true)
    world.settle()
    check("the sender is let in", ada.link.phase() == .ready && ada.approval == .accepted(remember: true))
    guard let pairing = ada.saved?.data else { return check("both sides remember", false) }
    check("both sides remember", try receiver.devices().map(\.device) == [deviceId(identity: adaKeys)] && readPairing(data: pairing).name == "Kitchen TV")

    let sid = newSessionId()
    let opened = try world.ask(ada, .openSession(sid: sid, mode: .url))
    var openedOnScreen = false
    if case .open(sid, .url, _, _, _)? = world.orders.last { openedOnScreen = true }
    check("a session opens", ada.answers[opened] == .done && openedOnScreen)
    _ = try world.ask(ada, .load(media: MediaRequest(sid: sid, source: .url(url: movie), title: "Film", startAt: 5_000)))
    guard case .load(let load)? = world.orders.last else { return check("the player is told what to load", false) }
    check("the player is told what to load", load.source == .url(url: movie) && load.startAt == 5_000)
    world.report(.playing, load: load.load, position: 5_000)
    world.advance(by: 300)
    check("the status comes back", ada.status?.state == .playing && ada.status?.media?.title == "Film" && ada.status?.media?.duration == 60_000)

    _ = try world.ask(ada, .pause())
    check("the player is told to pause", world.orders.last == .pause)
    world.report(.paused, load: load.load, position: 6_000)
    world.advance(by: 300)
    check("the status says paused", ada.status?.state == .paused && ada.status?.media?.position == 6_000)

    func byCode(_ typed: String) -> LinkTarget {
        .code(code: typed, receiver: receiver.deviceId(), relay: nil, addresses: [address])
    }
    world.advance(by: 1_000) // The pause that the receiver keeps between two prompts.
    let ben = try world.connect("Ben's tablet", byCode(code.lowercased()))
    _ = receiver.answer(now: world.now, id: receiver.prompt()?.id ?? 0, allow: true, remember: false)
    world.settle()
    check("a typed code lets a second sender in as a guest", ben.approval == .accepted(remember: false) && ben.saved?.guest == true)
    check("it sees what is playing", ben.status?.session?.ownerName == "Ada's phone")
    let busy = ben.refusal(try world.ask(ben, .openSession(sid: newSessionId(), mode: .url)))
    check("it is told who is casting", busy?.code == .busy && busy?.owner == "Ada's phone")
    let hologram = ben.refusal(try world.ask(ben, .openSession(sid: newSessionId(), mode: .other(name: "hologram"), takeover: sid)))
    check("a mode from a later version is only refused", hologram?.code == .notSupported)
    check("a malformed session ID is a typed error", problem { _ = try ben.link.send(now: world.now, command: .play(sid: "?")) } == .InvalidSessionId)

    let mirror = newSessionId()
    _ = try world.ask(ben, .openSession(sid: mirror, mode: .mirror, takeover: sid))
    check("the owner hears that its cast was replaced", ada.closed.count == 1 && ada.closed.allSatisfy { $0 == (sid, .replaced) })
    let offered = try world.ask(ben, .offerRtc(offer: RtcDescription(sid: mirror, generation: 1, sdp: "v=0 offer")))
    check("an offer reaches the player", world.orders.last == .answerRtc(offer: RtcDescription(sid: mirror, generation: 1, sdp: "v=0 offer")))
    receiver.rtcAnswer(now: world.now, generation: 1, sdp: "v=0 answer")
    receiver.rtcCandidate(now: world.now, generation: 1, candidate: "candidate:1", sdpMid: "0", sdpMlineIndex: 0)
    world.settle()
    check("the answer comes back", ben.answers[offered] == .rtc(description: RtcDescription(sid: mirror, generation: 1, sdp: "v=0 answer")))
    check("so does a candidate", ben.candidates.map(\.candidate) == ["candidate:1"])

    let eve = try world.connect("Eve", byCode(code.dropLast() + (code.hasSuffix("X") ? "Y" : "X")))
    check("a wrong code ends the link", eve.failure == .badCode && eve.link.phase() == .ended)
    check("and asks nobody", receiver.prompt() == nil)

    receiver.tick(now: -1)
    receiver.binary(now: world.now, socket: -5, data: Data([1]))
    receiver.binary(now: world.now, socket: .max, data: Data([1]))
    receiver.binary(now: world.now, socket: receiver.acceptDirect(now: world.now), data: Data([1, 2, 3]))
    receiver.closed(now: world.now, socket: 999, code: -1)
    receiver.httpDone(now: world.now, id: -1, response: nil)
    ada.link.binary(now: world.now, socket: ada.wires.keys.first ?? 0, data: Data(count: 70_000))
    ada.link.closed(now: world.now, socket: 12_345, code: 70_000)
    world.settle()
    world.advance(by: 20_000)
    check("nonsense does no harm", ada.link.phase() == .ready && ben.link.phase() == .ready)

    let again = try World(identity: world.identity, state: world.state)
    check("a restarted receiver knows its devices", again.receiver.devices().map(\.name) == ["Ada's phone"])
    check("damaged state is a typed error", problem { _ = try World(identity: world.identity, state: Data([0])) } == .DamagedState)

    ada.link.rename(now: world.now, name: "Ada's tablet")
    world.settle()
    check("a new name reaches the receiver", receiver.devices().map(\.name) == ["Ada's tablet"])

    ada.link.forget(now: world.now)
    world.settle()
    check("forgetting works on both sides", ada.forgotten == receiver.deviceId() && receiver.devices().isEmpty)
    check("and ends the link", ada.link.phase() == .ended)
    let late = try world.connect("Ada's phone", .paired(pairing: pairing, addresses: [address]), identity: adaKeys)
    check("the old pairing is of no use", late.failure == .unpaired)

    receiver.shutDown(now: world.now)
    world.settle()
    check("the receiver says goodbye", ben.wires.isEmpty)
    check("and the sender knows why", ben.link.isSwitchedOff() && ben.link.phase() == .reconnecting)
}

do {
    try withoutAnEngine()
    try conversation()
} catch {
    check("nothing throws: \(error)", false)
}
if failures > 0 {
    print("\(failures) failed")
    exit(1)
}
