package sh.contrail.engine.sending

import sh.contrail.core.Answer
import sh.contrail.core.CastMode
import sh.contrail.core.CastStatus
import sh.contrail.core.CloseReason
import sh.contrail.core.Command
import sh.contrail.core.ErrorCode
import sh.contrail.core.IceServer
import sh.contrail.core.MediaRequest
import sh.contrail.core.MediaSource
import sh.contrail.core.PlaybackState
import sh.contrail.core.RtcCandidate
import sh.contrail.core.RtcDescription
import sh.contrail.core.VideoCapability
import sh.contrail.core.newSessionId
import sh.contrail.engine.Log

/** One cast of ours: opening it, the media connection, and what becomes of it. */
internal class Cast(private val desk: Desk, private val visit: Visit, val content: Content, val wish: Long) {
    private enum class Stage {
        /** The display has not agreed yet. */
        OPENING,
        STARTING,
        UP,
    }

    var sid = newSessionId()
        private set
    private var mode: CastMode = CastMode.Mirror
    private var stage = Stage.OPENING
    private var loaded = false
    var held = false
        private set

    /** The address of the file, while a display on this network reads it. */
    private var served: String? = null

    /** When the display should have come for it. */
    private var expectedBy: Long? = null

    /** The last the display said about a film that was going well. */
    private var good: Playing? = null
    private val answers = FileAnswers { why -> desk.loop.post { if (isOurs) broke(Failure(Reason.FILE_GONE, why)); desk.followUp() } }
    private var line: Line? = null
    private var generation = 0L

    /** When this device last changed networks. */
    private var movedAt = Long.MIN_VALUE / 2

    /** One media connection. A new one takes over when the old one breaks. */
    private inner class Line(val generation: Long, val everUp: Boolean, ttl: Long) {
        var connection: MediaConnection? = null
        var offered = false
        var answered = false
        var up = false
        var wasUp = everUp
        var mendAt: Long? = null

        /** When to see whether the credentials of a server that passes the media on will be missed: a quarter of the time is left then. */
        var checkAt: Long? = if (ttl > 0) now + ttl * 750 else null

        /** Another one is needed as soon as this one has been answered. */
        var again = false

        /** Another one is on its way. */
        var leaving = false

        /** Every address of ours that it has gone out from, and whether the system preferred it then. */
        val ways = HashMap<String, Boolean>()

        /** When to see whether they are all still there. */
        var lookAt: Long? = null
    }

    val isUp get() = stage == Stage.UP
    val isMirror get() = content is Content.Live

    /** A link plays on without us. */
    val needsUs get() = content !is Content.Link || !isUp
    private val isOurs get() = visit.cast === this
    private val now get() = desk.loop.now

    fun deadline(): Long? = listOfNotNull(line?.mendAt, line?.checkAt, line?.lookAt, expectedBy).minOrNull()

    /** Something was due. */
    fun late() {
        if (expectedBy?.let { now >= it } == true) {
            expectedBy = null
            if (canTakeOtherWay()) return sendOverChannel()
        }
        mendIfDue()
    }

    /** Lets go of everything on this side. */
    fun close() {
        line?.connection?.close()
        line = null
        unserve()
    }

    /** Whether the display never came for the file, and takes it another way too. */
    private fun canTakeOtherWay(): Boolean {
        val address = served ?: return false
        return CastMode.File in visit.capabilities?.modes.orEmpty() && !desk.shelf.wasAskedFor(address)
    }

    private fun unserve() {
        expectedBy = null
        served?.let(desk.shelf::remove)
        served = null
    }

    fun open(takeover: String?) {
        val modes = visit.capabilities?.modes.orEmpty()
        val wanted = when (content) {
            is Content.Live -> CastMode.Mirror
            is Content.Link -> CastMode.Url
            // Straight across the network when nothing is in between, and over the media connection otherwise.
            is Content.File -> if (!visit.isApart && visit.localAddress() != null && CastMode.Url in modes) CastMode.Url else CastMode.File
        }
        if (wanted !in modes) return desk.fail(Failure(Reason.NOT_SUPPORTED, "the display has no $wanted", mode = wanted))
        desk.remember(content)
        visit.cast?.let { old ->
            visit.cast = null
            old.close()
            desk.release(old.content)
        }
        visit.cast = this
        openSession(wanted, takeover)
    }

    private fun openSession(wanted: CastMode, takeover: String?) {
        mode = wanted
        stage = Stage.OPENING
        val opening = sid
        visit.ask(Command.OpenSession(opening, wanted, takeover, content.name?.let(Content::withoutEnding))) { outcome ->
            when {
                // Cancelled, or something newer was started, while the display was thinking.
                !isOurs || sid != opening -> if (outcome.worked) visit.ask(Command.CloseSession(opening))
                outcome.code is ErrorCode.Busy -> {
                    visit.cast = null
                    close()
                    desk.askToReplace(this, outcome.owner)
                }
                !outcome.worked -> {
                    visit.cast = null
                    close()
                    outcome.failure?.let(desk::fail)
                }
                else -> opened()
            }
        }
    }

    private fun opened() {
        stage = Stage.STARTING
        when (content) {
            is Content.Live -> visit.fetchIceServers()
            is Content.Link -> load(MediaSource.Url(content.url), content.title, null)
            is Content.File -> {
                val file = content.file
                val title = Content.withoutEnding(file.name)
                if (mode is CastMode.Url) {
                    // The way to the display may have changed in the meantime.
                    val near = visit.localAddress() ?: return sendOverChannel()
                    val address = desk.shelf.put(file, near)
                    served = address
                    load(MediaSource.Url(address), title, file.mime)
                } else {
                    answers.offer(1, file)
                    // A film that lost its way on another network goes on where it was.
                    load(MediaSource.File(1, file.name, file.size), title, file.mime, good?.positionAt(now)?.takeIf { it > 0 })
                    visit.fetchIceServers()
                }
            }
        }
    }

    /**
     * The display could not fetch the file from here: many networks keep the devices on them apart. The media connection
     * finds a way around that.
     */
    private fun sendOverChannel() {
        Log.info("the display cannot fetch the file, so it goes over the media connection")
        visit.isApart = true
        unserve()
        sid = newSessionId()
        loaded = false
        openSession(CastMode.File, null)
    }

    private fun load(source: MediaSource, title: String?, mime: String?, startAt: Long? = null) {
        val loading = sid
        visit.ask(Command.Load(MediaRequest(sid = loading, source = source, mime = mime, title = title, startAt = startAt))) { outcome ->
            if (!isOurs || sid != loading) return@ask
            if (outcome.worked) {
                loaded = true
                if (served != null) expectedBy = now + COME_FOR_IT
                seeIfUp()
            } else {
                outcome.failure?.let(::broke)
            }
        }
    }

    // ---------------------------------------------------------------- the media connection

    /** The servers that help with it are known. */
    fun connect(servers: List<IceServer>, ttl: Long) {
        if (stage == Stage.OPENING || mode is CastMode.Url) return
        val old = line
        old?.connection?.close()
        val next = Line(++generation, old?.wasUp == true, ttl)
        line = next
        val report = { news: MediaNews -> desk.loop.post { if (isOurs && line === next) media(next, news); desk.followUp() } }
        val capabilities = visit.capabilities
        next.connection = when (content) {
            is Content.Live -> {
                val video = capabilities?.video.orEmpty()
                desk.media.live(
                    content.feed, servers,
                    MediaMaker.Terms(if (video.any { it.codec == "h264" }) video else video + USUAL, "opus" in capabilities?.audio.orEmpty(), held),
                    report,
                )
            }
            else -> desk.media.files(servers, answers, report)
        }
    }

    private fun media(line: Line, news: MediaNews) {
        when (news) {
            is MediaNews.Offer -> {
                line.offered = true
                visit.ask(Command.OfferRtc(RtcDescription(sid, line.generation, news.sdp))) { answered(line, it) }
            }
            is MediaNews.Candidate -> visit.tell(Command.AddCandidate(RtcCandidate(sid, line.generation, news.candidate, news.mid, news.line)))
            is MediaNews.Connected -> {
                line.up = news.up
                if (news.up) {
                    line.wasUp = true
                    line.mendAt = null
                    seeIfUp()
                } else if (line.mendAt == null && !line.leaving) {
                    // A broken connection gets a moment to mend itself, which it cannot do on another network.
                    line.mendAt = if (now - movedAt < MOVED) now else now + MEND
                }
            }
            is MediaNews.Way -> {
                if (desk.media.isOurs(news.from)) line.ways[news.from] = desk.media.isPreferred(news.from)
                look(line)
            }
            is MediaNews.NoPath -> if (line.leaving) {} else if (line.wasUp) line.mendAt = now else broke(Failure(Reason.NO_PATH, news.detail))
            is MediaNews.Failed -> broke(news.failure)
        }
    }

    private fun answered(line: Line, outcome: Outcome) {
        if (!isOurs || this.line !== line) return
        line.answered = true
        val answer = outcome.answer
        when {
            !outcome.worked -> outcome.failure?.let(::broke)
            answer !is Answer.Rtc -> broke(Failure(Reason.UNEXPECTED, "there is no answer in the answer"))
            else -> {
                line.connection?.answer(answer.description.sdp)
                if (line.again) visit.fetchIceServers()
            }
        }
    }

    fun remoteCandidate(candidate: RtcCandidate) {
        val line = line?.takeIf { it.generation == candidate.generation } ?: return
        if (candidate.candidate.isNotEmpty()) line.connection?.candidate(candidate.candidate, candidate.sdpMid, candidate.sdpMlineIndex)
    }

    /** Another connection for the same cast, when the old one has not come back by itself. */
    private fun mendIfDue() {
        val line = line ?: return
        if (line.lookAt?.let { now >= it } == true) {
            line.lookAt = null
            leaveIfGone(line)
        }
        if (line.checkAt?.let { now >= it } == true) {
            line.checkAt = null
            line.connection?.askForPath { relayed ->
                desk.loop.post {
                    if (relayed && isOurs && this.line === line) line.mendAt = now
                    desk.followUp()
                }
            }
        }
        if (line.mendAt?.let { now >= it } != true) return
        if (!visit.connected) {
            // Nobody would hear of the new one, and without the server it has fewer ways to go.
            line.mendAt = now + SOON
            return
        }
        line.mendAt = null
        Log.info("the media connection broke or will soon, so there is a new one")
        line.leaving = true
        // An offer has to be answered before the next one goes out.
        if (line.answered) visit.fetchIceServers() else line.again = true
    }

    /** The display can be talked to again. An offer that was on its way when the connection to it broke is lost, and there will be no answer. */
    fun isBack() {
        val line = line?.takeIf { it.offered && !it.answered } ?: return
        Log.info("an offer may have got lost, so there is a new one")
        line.answered = true
        line.leaving = false
        line.mendAt = now
    }

    /** The media connection may still hold, on a network that is still there. If it does not, waiting will not bring it back. */
    fun networkChanged() {
        movedAt = now
        val line = line ?: return
        if (line.mendAt != null) line.mendAt = now
        look(line)
    }

    /** Sees whether the addresses are still there, now and once more when the system has caught up. */
    private fun look(line: Line) {
        leaveIfGone(line)
        line.lookAt = if (line.leaving || line.mendAt != null) null else now + SETTLE
    }

    /**
     * WebRTC goes on by itself over another network, but some displays go on talking to the old address (libnice does, in
     * the ones for Linux and Windows). They get pictures then and cannot say that they miss one, and stand still for ever.
     * And when the Wi-Fi is back, the mobile network goes half a minute later and would take the picture along.
     */
    private fun leaveIfGone(line: Line) {
        if (line.leaving || !line.wasUp) return
        val gone = line.ways.count { (address, preferred) -> !desk.media.isOurs(address) || (preferred && !desk.media.isPreferred(address)) }
        Log.info("$gone of the ${line.ways.size} ways that the media went have gone or have become second best")
        if (gone == 0) return
        line.mendAt = now
    }

    fun hold(paused: Boolean) {
        held = paused
        line?.connection?.hold(paused)
    }

    // ---------------------------------------------------------------- how it goes

    private fun seeIfUp(status: CastStatus? = null) {
        if (stage != Stage.STARTING) return
        val up = when (mode) {
            is CastMode.Mirror -> status?.state == PlaybackState.PLAYING && status.session?.sid == sid
            is CastMode.File -> loaded && line?.up == true
            else -> loaded
        }
        if (!up) return
        stage = Stage.UP
        desk.isUp(this)
    }

    fun status(status: CastStatus) {
        if (stage == Stage.OPENING) return
        val session = status.session
        if (session?.sid != sid) {
            // It ended while we were away.
            return desk.over(this, Note.REPLACED.takeIf { session != null && session.owner != desk.me })
        }
        if (status.state != PlaybackState.ERROR) {
            if (status.media != null) good = Playing.of(status, now, desk.me)
            return seeIfUp(status)
        }
        val problem = status.problem
        // A file that the display could not fetch goes another way before anyone hears of it.
        // Some displays say that they cannot play what they could not even reach.
        if (served != null && CastMode.File in visit.capabilities?.modes.orEmpty() && (problem?.code is ErrorCode.LoadFailed || canTakeOtherWay())) return sendOverChannel()
        broke((problem?.code ?: ErrorCode.Internal).asFailure(problem?.detail.orEmpty()))
    }

    fun closedByDisplay(reason: CloseReason) = when (reason) {
        is CloseReason.Ended, is CloseReason.Done -> desk.over(this, null)
        is CloseReason.Replaced -> desk.over(this, Note.REPLACED)
        is CloseReason.Stopped -> desk.over(this, Note.STOPPED)
        is CloseReason.Receiver -> desk.over(this, Note.STOPPED_THERE)
        is CloseReason.Timeout -> if (isUp) desk.over(this, Note.TIMED_OUT) else broke(Failure(Reason.NO_PATH, "the display waited too long"))
        else -> broke(Failure(Reason.UNEXPECTED, "the display closed the cast: $reason"))
    }

    /** It failed, before or after it could be seen. */
    private fun broke(failure: Failure) {
        val lost = isUp && failure.reason == Reason.NO_PATH
        desk.endCast()
        desk.fail(if (lost) failure.copy(reason = Reason.CONNECTION_LOST) else failure)
    }

    private companion object {
        const val MEND = 3_000L

        /** How often to see whether the display can be talked to again. */
        const val SOON = 250L

        /** How long the system may take to put its addresses in order after a change. */
        const val SETTLE = 1_500L

        /** A media connection needs up to this long to notice that its network is gone. */
        const val MOVED = 20_000L

        /** How long a display on this network may take before it asks for a file. Where devices are kept apart, it would only give up much later. */
        const val COME_FOR_IT = 5_000L

        /** What every display takes, for one that does not say. */
        val USUAL = VideoCapability("h264", 1920, 1080, 30)
    }
}
