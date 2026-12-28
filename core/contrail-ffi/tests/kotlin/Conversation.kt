// A receiver and its senders in one process, over sockets that exist only in memory,
// with a clock that the test turns. The Swift test does the same.

import sh.contrail.core.*
import kotlin.system.exitProcess

private const val ADDRESS = "10.0.0.2:27272"
private const val MOVIE = "https://example.com/film.mp4"

private var failures = 0

private fun check(what: String, passed: Boolean) {
    println("${if (passed) "ok    " else "FAILED"} $what")
    if (!passed) failures += 1
}

private inline fun <reified E : Throwable> problemOf(call: () -> Unit): E? =
    try {
        call()
        null
    } catch (error: Throwable) {
        error as? E
    }

private fun profile(name: String, kind: DeviceKind, volume: Boolean = false) = DeviceProfile(
    name = name,
    kind = kind,
    app = "contrail-test/1",
    capabilities = Capabilities(
        modes = listOf(CastMode.Url, CastMode.Mirror, CastMode.File),
        video = listOf(VideoCapability(codec = "h264", width = 1920, height = 1080, fps = 30)),
        audio = listOf("opus"),
        volume = volume,
    ),
)

private class Sender(val name: String, val link: SenderLink) {
    /** The receiver's name for each of this sender's sockets. */
    val wires = mutableMapOf<Long, Long>()
    val events = mutableListOf<SenderEvent>()
    var saved: StoredPairing? = null
    var forgotten: String? = null

    inline fun <reified E : SenderEvent> last(): E? = events.filterIsInstance<E>().lastOrNull()

    val status get() = last<SenderEvent.StatusChanged>()?.status
    val approval get() = last<SenderEvent.ApprovalChanged>()?.state
    val failure get() = last<SenderEvent.Ended>()?.failure

    fun answer(id: Long) = events.filterIsInstance<SenderEvent.CommandDone>().find { it.id == id }?.answer

    fun refusal(id: Long) =
        events.filterIsInstance<SenderEvent.CommandFailed>().find { it.id == id }?.failure as? CommandFailure.Refused
}

private class World(val identity: ByteArray, state: ByteArray? = null) {
    var now = 1_000L
    var state = state
    val senders = mutableListOf<Sender>()
    val events = mutableListOf<ReceiverEvent>()

    val receiver = Receiver(
        identity,
        profile("Kitchen TV", DeviceKind.Tv, volume = true),
        defaultSettings().copy(addresses = listOf(ADDRESS)),
        state,
        now,
        1_790_000_000_000,
    )

    val orders get() = events.filterIsInstance<ReceiverEvent.Player>().map { it.order }

    fun connect(name: String, target: LinkTarget, identity: ByteArray = newIdentity()): Sender {
        val sender = Sender(name, SenderLink(identity, profile(name, DeviceKind.Phone), target, now))
        senders += sender
        settle()
        return sender
    }

    fun ask(sender: Sender, command: Command): Long {
        val id = sender.link.send(now, command)
        settle()
        return id
    }

    fun report(state: PlayerState, load: Long, position: Long) {
        receiver.player(now, PlayerReport(load = load, state = state, position = position, duration = 60_000))
        settle()
    }

    /** Carries out what everyone wants until nobody wants anything. */
    fun settle() {
        do {
            var busy = false
            while (true) {
                carryOut(receiver.poll() ?: break)
                busy = true
            }
            for (sender in senders) {
                while (true) {
                    carryOut(sender, sender.link.poll() ?: break)
                    busy = true
                }
            }
        } while (busy)
    }

    fun advance(by: Long) {
        val end = now + by
        while (true) {
            val due = (senders.map { it.link.deadline() } + receiver.deadline()).filterNotNull().minOrNull()
            if (due == null || due > end) break
            now = maxOf(now, due)
            receiver.tick(now)
            senders.forEach { it.link.tick(now) }
            settle()
        }
        now = end
    }

    private fun carryOut(output: ReceiverOutput) {
        when (output) {
            is ReceiverOutput.SendBinary -> at(output.socket)?.let { (sender, socket) -> sender.link.binary(now, socket, output.data) }
            is ReceiverOutput.SendText -> at(output.socket)?.let { (sender, socket) -> sender.link.text(now, socket, output.text) }
            is ReceiverOutput.Close -> at(output.socket)?.let { (sender, socket) ->
                sender.wires -= socket
                sender.link.closed(now, socket, output.code)
            }
            is ReceiverOutput.Store -> state = output.state
            is ReceiverOutput.Event -> events += output.event
            is ReceiverOutput.Open, is ReceiverOutput.Http -> check("a receiver without a relay asks for nothing", false)
        }
    }

    private fun carryOut(sender: Sender, output: SenderOutput) {
        when (output) {
            is SenderOutput.Open -> {
                if (output.url != "ws://$ADDRESS/v1/ws") check("a sender opens ${output.url}", false)
                sender.wires[output.socket] = receiver.acceptDirect(now)
                sender.link.opened(now, output.socket)
            }
            is SenderOutput.SendBinary -> sender.wires[output.socket]?.let { receiver.binary(now, it, output.data) }
            is SenderOutput.SendText -> sender.wires[output.socket]?.let { receiver.text(now, it, output.text) }
            is SenderOutput.Close -> sender.wires.remove(output.socket)?.let { receiver.closed(now, it, output.code) }
            is SenderOutput.Http -> sender.link.httpDone(now, output.request.id, null)
            is SenderOutput.Save -> sender.saved = output.pairing
            is SenderOutput.Forget -> sender.forgotten = output.receiver
            is SenderOutput.Event -> sender.events += output.event
        }
    }

    private fun at(socket: Long): Pair<Sender, Long>? = senders.firstNotNullOfOrNull { sender ->
        sender.wires.entries.find { it.value == socket }?.let { sender to it.key }
    }
}

private fun withoutAnEngine() {
    val identity = newIdentity()
    check("keys give a device ID", deviceId(identity).length == 20 && deviceId(identity) == deviceId(identity.copyOf()))
    check("damaged keys are a typed error", problemOf<ContrailException.DamagedIdentity> { deviceId(byteArrayOf(1, 2)) } != null)

    check("a typed code is read as people type it", readCode("k7-4m9x") == CodeInfo(publicHalf = "K7", display = "K7 4M9X", length = 6))
    val typo = problemOf<ContrailException.InvalidCode> { readCode("K7 4MOX") }
    check("a typo is named", typo?.problem == CodeProblem.NeverUsed("O"))

    val lookup = codeLookup("K7 4M9X", "contrail.sh")
    check("a lookup holds half of the code", lookup.method == "GET" && lookup.url == "https://contrail.sh/v1/pair/code/K7")
    val found = HttpResponse(status = 200, body = """{"deviceId":"mfrggzdfmztwq2lknnwg"}""".encodeToByteArray())
    check("a lookup finds a receiver", readCodeLookup(found) == "mfrggzdfmztwq2lknnwg")
    val limited = HttpResponse(status = 429, retryAfter = 7, body = byteArrayOf())
    check("a lookup says how long to wait", problemOf<LookupException.RateLimited> { readCodeLookup(limited) }?.retryAfter == 7L)
    check("no answer is an error", problemOf<LookupException.Failed> { readCodeLookup(null) } != null)

    val about = """{"software":"x/1","protocol":[1],"host":"contrail.sh","features":["turn"],"codeLength":6}"""
    check("a relay says how long its codes are", readRelayInfo(HttpResponse(status = 200, body = about.encodeToByteArray()))?.codeLength == 6)
    check("a relay address has one form", readRelayAddress("https://Contrail.sh:443").address == "contrail.sh")

    val read = FileRequest.Read(id = 7, file = 1, offset = 65_536, length = 1_024)
    check("a file request survives the trip", readFileRequest(encodeFileRequest(read)) == read)
    val reply = readFileReply(encodeFileReply(FileReply.Data(id = 7, data = byteArrayOf(1, 2, 3))))
    check("a file reply survives the trip", (reply as? FileReply.Data)?.data.contentEquals(byteArrayOf(1, 2, 3)))
    check("a damaged file request is a typed error", problemOf<ContrailException.InvalidFileMessage> { readFileRequest(byteArrayOf(1)) } != null)
}

private fun conversation() {
    val world = World(newIdentity())
    val receiver = world.receiver
    world.settle()
    receiver.input()

    val offer = receiver.offer()
    val link = readLink(offer.url!!)
    check("the receiver shows a link to itself", link == LinkInfo(receiver = receiver.deviceId(), relay = null, addresses = listOf(ADDRESS)))
    check("the link has a form that opens the app", appLink(offer.url).startsWith("contrail://c/"))
    val nearby = receiver.advertisement().let { readDiscovered(it.instance, it.txt, listOf(ADDRESS)) }
    check("the receiver is found nearby", nearby?.receiver == receiver.deviceId() && nearby.name == "Kitchen TV" && nearby.compatible)
    check("the code finds it too", nearby?.publicHalf == readCode(offer.code!!).publicHalf)

    val adaKeys = newIdentity()
    val ada = world.connect("Ada's phone", LinkTarget.Link(offer.url), adaKeys)
    val prompt = receiver.prompt()
    check("a scanned link brings up a prompt", prompt?.name == "Ada's phone" && prompt.method == ApprovalMethod.SCREEN)
    check("the sender waits for it", ada.link.phase() == LinkPhase.WAITING_FOR_APPROVAL)
    check("an answer to another prompt is refused", !receiver.answer(world.now, prompt!!.id + 1, true))
    receiver.answer(world.now, prompt.id, allow = true, remember = true)
    world.settle()
    check("the sender is let in", ada.link.phase() == LinkPhase.READY && ada.approval == ApprovalState.Accepted(remember = true))
    check("both sides remember", receiver.devices().singleOrNull()?.device == deviceId(adaKeys) && readPairing(ada.saved!!.data).name == "Kitchen TV")

    val sid = newSessionId()
    val opened = world.ask(ada, Command.OpenSession(sid = sid, mode = CastMode.Url))
    check("a session opens", ada.answer(opened) == Answer.Done && world.orders.any { it is PlayerOrder.Open && it.sid == sid })
    world.ask(ada, Command.Load(MediaRequest(sid = sid, source = MediaSource.Url(MOVIE), title = "Film", startAt = 5_000)))
    val load = world.orders.filterIsInstance<PlayerOrder.Load>().single().media
    check("the player is told what to load", load.source == MediaSource.Url(MOVIE) && load.startAt == 5_000L)
    world.report(PlayerState.Playing, load.load, 5_000)
    world.advance(300)
    check("the status comes back", ada.status?.state == PlaybackState.PLAYING && ada.status?.media?.title == "Film" && ada.status?.media?.duration == 60_000L)

    world.ask(ada, Command.Pause())
    check("the player is told to pause", world.orders.last() == PlayerOrder.Pause)
    world.report(PlayerState.Paused, load.load, 6_000)
    world.advance(300)
    check("the status says paused", ada.status?.state == PlaybackState.PAUSED && ada.status?.media?.position == 6_000L)

    val code = receiver.offer().code!!
    val byCode = { typed: String -> LinkTarget.Code(code = typed, receiver = receiver.deviceId(), relay = null, addresses = listOf(ADDRESS)) }
    world.advance(1_000) // The pause that the receiver keeps between two prompts.
    val ben = world.connect("Ben's tablet", byCode(code.lowercase()))
    receiver.answer(world.now, receiver.prompt()!!.id, allow = true, remember = false)
    world.settle()
    check("a typed code lets a second sender in as a guest", ben.approval == ApprovalState.Accepted(remember = false) && ben.saved?.guest == true)
    check("it sees what is playing", ben.status?.session?.ownerName == "Ada's phone")
    val busy = world.ask(ben, Command.OpenSession(sid = newSessionId(), mode = CastMode.Url))
    check("it is told who is casting", ben.refusal(busy)?.code == ErrorCode.Busy && ben.refusal(busy)?.owner == "Ada's phone")
    val hologram = world.ask(ben, Command.OpenSession(sid = newSessionId(), mode = CastMode.Other("hologram"), takeover = sid))
    check("a mode from a later version is only refused", ben.refusal(hologram)?.code == ErrorCode.NotSupported)
    check("a malformed session ID is a typed error", problemOf<ContrailException.InvalidSessionId> { ben.link.send(world.now, Command.Play(sid = "?")) } != null)

    val mirror = newSessionId()
    world.ask(ben, Command.OpenSession(sid = mirror, mode = CastMode.Mirror, takeover = sid))
    check("the owner hears that its cast was replaced", ada.last<SenderEvent.SessionClosed>() == SenderEvent.SessionClosed(sid, CloseReason.Replaced))
    val offered = world.ask(ben, Command.OfferRtc(RtcDescription(sid = mirror, generation = 1, sdp = "v=0 offer")))
    check("an offer reaches the player", (world.orders.last() as? PlayerOrder.AnswerRtc)?.offer?.sdp == "v=0 offer")
    receiver.rtcAnswer(world.now, 1, "v=0 answer")
    receiver.rtcCandidate(world.now, 1, "candidate:1", "0", 0)
    world.settle()
    check("the answer comes back", (ben.answer(offered) as? Answer.Rtc)?.description?.sdp == "v=0 answer")
    check("so does a candidate", ben.last<SenderEvent.RemoteCandidate>()?.candidate?.candidate == "candidate:1")

    val wrong = code.dropLast(1) + if (code.last() == 'X') 'Y' else 'X'
    val eve = world.connect("Eve", byCode(wrong))
    check("a wrong code ends the link", eve.failure == LinkFailure.BadCode && eve.link.phase() == LinkPhase.ENDED)
    check("and asks nobody", receiver.prompt() == null)

    receiver.tick(-1)
    receiver.binary(world.now, -5, byteArrayOf(1))
    receiver.binary(world.now, Long.MAX_VALUE, byteArrayOf(1))
    receiver.binary(world.now, receiver.acceptDirect(world.now), byteArrayOf(1, 2, 3))
    receiver.closed(world.now, 999, -1)
    receiver.httpDone(world.now, -1, null)
    ada.link.binary(world.now, ada.wires.keys.first(), ByteArray(70_000))
    ada.link.closed(world.now, 12_345, 70_000)
    world.settle()
    world.advance(20_000)
    check("nonsense does no harm", ada.link.phase() == LinkPhase.READY && ben.link.phase() == LinkPhase.READY)

    val again = World(world.identity, world.state)
    check("a restarted receiver knows its devices", again.receiver.devices().map { it.name } == listOf("Ada's phone"))
    check("damaged state is a typed error", problemOf<ContrailException.DamagedState> { World(world.identity, byteArrayOf(0)) } != null)

    ada.link.rename(world.now, "Ada's tablet")
    world.settle()
    check("a new name reaches the receiver", receiver.devices().map { it.name } == listOf("Ada's tablet"))

    val pairing = ada.saved!!.data
    ada.link.forget(world.now)
    world.settle()
    check("forgetting works on both sides", ada.forgotten == receiver.deviceId() && receiver.devices().isEmpty())
    check("and ends the link", ada.link.phase() == LinkPhase.ENDED)
    val late = world.connect("Ada's phone", LinkTarget.Paired(pairing, listOf(ADDRESS)), adaKeys)
    check("the old pairing is of no use", late.failure == LinkFailure.Unpaired)

    receiver.shutDown(world.now)
    world.settle()
    check("the receiver says goodbye", ben.wires.isEmpty())
    check("and the sender knows why", ben.link.isSwitchedOff() && ben.link.phase() == LinkPhase.RECONNECTING)
}

fun main() {
    withoutAnEngine()
    conversation()
    if (failures > 0) {
        println("$failures failed")
        exitProcess(1)
    }
}
