package sh.contrail.engine.sending

import sh.contrail.core.Answer
import sh.contrail.core.ApprovalMethod
import sh.contrail.core.ApprovalState
import sh.contrail.core.Capabilities
import sh.contrail.core.CastStatus
import sh.contrail.core.Command
import sh.contrail.core.CommandFailure
import sh.contrail.core.ContrailException
import sh.contrail.core.DeviceKind
import sh.contrail.core.ErrorCode
import sh.contrail.core.LinkFailure
import sh.contrail.core.LinkPhase
import sh.contrail.core.LinkTarget
import sh.contrail.core.PlaybackState
import sh.contrail.core.SenderEvent
import sh.contrail.engine.SenderConnection

/** A way to a display that does not need it to know us. */
internal class Way(
    val target: LinkTarget,
    /** A link can be used again. A typed code cannot. */
    val scanned: Boolean,
    /** The display has no server, so it can only be reached on its own network. */
    val onlyNearby: Boolean,
)

/** What came of a command. */
internal class Outcome(val answer: Answer?, val refusal: CommandFailure?) {
    val worked get() = refusal == null
    val failure get() = refusal?.asFailure()
    val code get() = (refusal as? CommandFailure.Refused)?.code

    /** Who has the display, when it is busy. */
    val owner get() = (refusal as? CommandFailure.Refused)?.owner.orEmpty()
}

/** A visit to one display: getting there, being let in, and hearing what it says. */
internal class Visit(private val desk: Desk, val id: String, private var way: Way?, var code: List<String>?) {
    enum class Approval { WAITING, SCREEN, NUMBER, ACCEPTED }

    private var connection: SenderConnection? = null
    var name: String? = null
        private set
    var kind: DeviceKind? = null
        private set

    /** Whether the connection came from a QR code. */
    private var scanned = false

    /** The display waits for us before it asks anyone. */
    private var held = false
    var found = false
        private set
    var approval: Approval? = null
        private set
    var askedUntil: Long? = null
        private set
    var checkingNumber = false
        private set
    var numberWrong = false
        private set
    var capabilities: Capabilities? = null
        private set
    var status: Playing? = null
        private set
    private var session: String? = null
    var connected = true
        private set

    /** Whether the display has said that it is being switched off. One whose plug is pulled says nothing. */
    var switchedOff = false
        private set
    private var online: Boolean? = null
    private var giveUpAt: Long? = null
    var cast: Cast? = null

    /** The display could not fetch a file from this device. The next one need not try that way again. */
    var isApart = false
    private val asked = HashMap<Long, (Outcome) -> Unit>()

    val isAccepted get() = approval == Approval.ACCEPTED
    val isRunning get() = connection != null
    private val now get() = desk.loop.now
    private val isOnlyNearby get() = way?.onlyNearby == true || desk.pairing(id)?.let { it.relay == null } == true

    /** Whether the display can be reached without a new code. */
    val canComeBack get() = connection != null || way != null || desk.pairing(id) != null

    /** How to come back after a goodbye. Not at all with a typed code. */
    val again get() = way?.takeIf { it.scanned }

    val isPlaying get() = session != null && status?.state != PlaybackState.IDLE && status?.state != PlaybackState.ERROR

    /** The running cast of somebody else, or of this device from before the app was started. */
    fun someoneElses(): String? {
        val over = when (status?.state) {
            null, PlaybackState.IDLE, PlaybackState.ENDED, PlaybackState.ERROR -> true
            else -> false
        }
        return session?.takeIf { !over && it != cast?.sid }
    }

    fun deadline(): Long? = listOfNotNull(giveUpAt, cast?.deadline()).minOrNull()

    /** Something was due. */
    fun late() {
        cast?.late()
        if (giveUpAt?.let { now >= it } != true) return
        giveUpAt = null
        hangUp()
        val reason = when (online) {
            null -> if (isOnlyNearby) Reason.ELSEWHERE else Reason.NO_CONNECTION
            true -> Reason.TIMEOUT
            false -> Reason.OFFLINE
        }
        desk.fail(Failure(reason, "nobody was found"))
    }

    /** Opens the connection, over what the display knows about us if it does. */
    fun connect(byPairing: Boolean = desk.pairing(id) != null) {
        val known = desk.pairing(id).takeIf { byPairing }
        val way = way
        val target = when {
            known != null -> LinkTarget.Paired(known.data, desk.addresses(id))
            way != null -> way.target
            else -> return desk.fail(Failure(Reason.FORGOTTEN))
        }
        name = known?.name ?: name
        kind = known?.kind ?: kind
        held = known == null
        scanned = known == null && way?.scanned == true
        // A code is good for one try, whatever comes of it.
        if (known == null && !scanned) this.way = null
        giveUpAt = if (held) null else now + LOOK_FOR
        approval = null
        online = null
        asked.clear()
        connection = try {
            desk.connection(target, held, desk::followUp)
        } catch (error: ContrailException) {
            return desk.fail(Failure(Reason.UNEXPECTED, error.toString()))
        }
        // The one that was used last stands first.
        if (known != null) desk.keep(known)
    }

    fun poll(): SenderConnection.News? = connection?.poll()

    fun hurry() {
        connection?.hurry()
    }

    fun rename(name: String) {
        connection?.rename(name)
    }

    fun addresses(all: List<String>) {
        connection?.setAddresses(all)
    }

    fun hangUp() {
        connection?.disconnect()
        connection = null
    }

    /** Lets the display ask about us. Says whether that is new. */
    fun proceed(): Boolean {
        if (!held) return false
        held = false
        connection?.proceed()
        return true
    }

    fun ask(command: Command, hear: (Outcome) -> Unit = {}) {
        val id = connection?.send(command) ?: return
        asked[id] = hear
    }

    /** For what has no answer. */
    fun tell(command: Command) {
        connection?.send(command)
    }

    fun fetchIceServers() {
        connection?.fetchIceServers()
    }

    /** The address of this device that the display talks to directly. */
    fun localAddress(): String? = connection?.localAddress()

    fun begin(content: Content, wish: Long, takeover: String?) {
        Cast(desk, this, content, wish).open(takeover)
    }

    // ---------------------------------------------------------------- what the display says

    fun hear(event: SenderEvent) {
        when (event) {
            is SenderEvent.PhaseChanged -> when (event.phase) {
                LinkPhase.REACHED -> found = true
                LinkPhase.READY -> {
                    val wasAway = !connected
                    found = true
                    connected = true
                    switchedOff = false
                    giveUpAt = null
                    if (wasAway) cast?.isBack()
                }
                LinkPhase.RECONNECTING -> {
                    connected = false
                    switchedOff = connection?.isSwitchedOff == true
                }
                else -> {}
            }
            is SenderEvent.PresenceChanged -> {
                online = event.online
                if (giveUpAt != null) giveUpAt = now + if (event.online) LOOK_FOR else LOOK_FOR_ABSENT
            }
            is SenderEvent.ReceiverInfo -> {
                found = true
                giveUpAt = null
                name = Desk.plain(event.info.name).ifEmpty { null } ?: name
                kind = event.info.kind
            }
            is SenderEvent.ApprovalChanged -> approval(event.state)
            is SenderEvent.CapabilitiesChanged -> capabilities = event.capabilities
            is SenderEvent.StatusChanged -> status(event.status)
            is SenderEvent.SessionClosed -> cast?.takeIf { it.sid == event.sid }?.closedByDisplay(event.reason)
            is SenderEvent.CommandDone -> asked.remove(event.id)?.invoke(Outcome(event.answer, null))
            is SenderEvent.CommandFailed -> asked.remove(event.id)?.invoke(Outcome(null, event.failure))
            is SenderEvent.RemoteCandidate -> cast?.takeIf { it.sid == event.candidate.sid }?.remoteCandidate(event.candidate)
            is SenderEvent.IceServersReady -> cast?.connect(event.servers, event.ttl)
            is SenderEvent.Ended -> ended(event.failure)
            is SenderEvent.RouteChanged, is SenderEvent.RelayToken -> {}
        }
    }

    private fun approval(state: ApprovalState) {
        when (state) {
            is ApprovalState.Accepted -> {
                approval = Approval.ACCEPTED
                // It has done its work, and would only be a wrong code later.
                code = null
            }
            is ApprovalState.Pending -> {
                checkingNumber = false
                numberWrong = false
                askedUntil = now + (state.timeout ?: 60) * 1000
                approval = when (state.method) {
                    ApprovalMethod.NUMBER -> Approval.NUMBER
                    ApprovalMethod.SCREEN -> Approval.SCREEN
                    null -> Approval.WAITING
                }
            }
            // The connection ends as well, and says why.
            is ApprovalState.Denied -> {}
        }
    }

    private fun status(next: CastStatus) {
        status = Playing.of(next, now, desk.me)
        session = next.session?.sid
        cast?.status(next)
    }

    private fun ended(why: LinkFailure) {
        connection = null
        approval = null
        checkingNumber = false
        connected = true
        switchedOff = false
        status = null
        session = null
        capabilities = null
        giveUpAt = null
        cast?.let { desk.over(it, null) }
        if (why is LinkFailure.Unpaired && way != null) {
            // The display does not know us any more, but its code has just been read.
            desk.drop(id)
            return connect(byPairing = false)
        }
        val failure = why.asFailure(scanned)
        // A link that has changed never works again.
        if (failure.reason == Reason.LINK_CHANGED || failure.reason == Reason.CODE_REPLACED) way = null
        desk.fail(if (failure.reason == Reason.NO_CONNECTION && isOnlyNearby) failure.copy(reason = Reason.ELSEWHERE) else failure)
    }

    // ---------------------------------------------------------------- the remote control

    fun answer(number: String) {
        if (checkingNumber) return
        checkingNumber = true
        numberWrong = false
        ask(Command.SendNumber(number)) {
            checkingNumber = false
            numberWrong = it.code is ErrorCode.WrongNumber
        }
    }

    fun remote(command: Command) = ask(command) {
        when (it.failure?.reason) {
            // The status that follows shows that it is over.
            null, Reason.NOTHING_ON -> {}
            Reason.NOT_SUPPORTED -> desk.say(Note.NOT_POSSIBLE)
            else -> desk.say(Note.NO_REACTION)
        }
    }

    private companion object {
        /** How long to look for a display before saying what is in the way. */
        const val LOOK_FOR = 20_000L

        /** The same once the server has said that it is not there. It may be restarting. */
        const val LOOK_FOR_ABSENT = 8_000L
    }
}
