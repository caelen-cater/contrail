package sh.contrail.engine.sending

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import sh.contrail.core.Capabilities
import sh.contrail.core.CastMode
import sh.contrail.core.Command
import sh.contrail.core.ContrailException
import sh.contrail.core.DeviceKind
import sh.contrail.core.DeviceProfile
import sh.contrail.core.DiscoveredReceiver
import sh.contrail.core.HttpRequest
import sh.contrail.core.HttpResponse
import sh.contrail.core.LinkPhase
import sh.contrail.core.LinkTarget
import sh.contrail.core.LookupException
import sh.contrail.core.SenderEvent
import sh.contrail.core.StoredPairing
import sh.contrail.core.VideoCapability
import sh.contrail.core.codeLookup
import sh.contrail.core.deviceId
import sh.contrail.core.readCode
import sh.contrail.core.readCodeLookup
import sh.contrail.core.readLink
import sh.contrail.core.readPairing
import sh.contrail.core.readRelayAddress
import sh.contrail.core.readRelayInfo
import sh.contrail.core.relayInfoRequest
import sh.contrail.engine.DisplayVault
import sh.contrail.engine.Log
import sh.contrail.engine.Loop
import sh.contrail.engine.SenderConnection

/**
 * Everything that a person can do to show something on a display, without a screen of its own: [view] is what the
 * screens show, and they call the methods. One [loop] owns all of it, so any thread may call.
 *
 * Whatever comes back late belongs to a visit (the display we are talking to) or a wish (the last thing that the person
 * asked to show). When either has changed since, the answer is dropped.
 *
 * This is the shape of `apps/desktop/crates/sender`.
 */
class Desk(
    internal val loop: Loop,
    private val vault: DisplayVault,
    private val client: OkHttpClient,
    internal val media: MediaMaker,
    internal val shelf: Shelf,
    private val about: () -> About,
) {
    data class About(val name: String, val relay: String, val kind: DeviceKind, val app: String)

    /** Serves files to displays on this network. */
    interface Shelf {
        /** Puts a file up, and gives its address for a display that reaches this device at [host]. */
        fun put(file: OutgoingFile, host: String): String

        fun remove(address: String)

        /** Whether a display has come for it, so that there is a way from there to here. */
        fun wasAskedFor(address: String): Boolean
    }

    private val shown = MutableStateFlow(SendView())
    val view: StateFlow<SendView> = shown.asStateFlow()

    private val alarm = loop.Alarm()
    private val quick = client.newBuilder().callTimeout(10, TimeUnit.SECONDS).build()

    internal val me by lazy { deviceId(vault.identity) }
    private var known = emptyList<StoredPairing>()
    private var nearby = emptyMap<String, DiscoveredReceiver>()

    /** Where a display was on this network when its code was scanned. Many networks do not pass on what displays say about themselves. */
    private val scanned = HashMap<String, List<String>>()
    private var ready = false

    private var codeLength: Pair<String, Int?>? = null

    /** How many codes were tried. Only the answer about the last one counts. */
    private var codes = 0
    private var checking: String? = null
    private var codeFailure: Failure? = null

    /** Displays that share the first half of a code, and that code. */
    private var several = emptyList<String>()
    private var severalCode = ""

    private var visit: Visit? = null
    private var wish: PendingWish? = null
    private var wishes = 0L
    private var last: Pair<Source, Content?>? = null
    private var failure: Failure? = null
    private var note: Note? = null

    /** What the person asked to show, from the first press until it is on the display. */
    private class PendingWish(val number: Long, val source: Source, var content: Content?, val reading: Reading? = null) {
        var name = content?.name

        /** The system has a question of its own on this screen. */
        val isAsking get() = content == null && reading == null

        /** Another's cast that the person has agreed to replace. */
        var takeover: String? = null

        /** Who has to be replaced, while the person decides. */
        var replace: String? = null
    }

    fun start() = act {
        if (ready) return@act
        known = vault.displays().mapNotNull {
            try {
                readPairing(it)
            } catch (error: ContrailException) {
                Log.error("what is known about a display cannot be read", error)
                null
            }
        }
        ready = true
        askCodeLength()
    }

    // ---------------------------------------------------------------- what a person does

    /** A link from a QR code. */
    fun open(link: String) = act { openLink(link) }

    /** What was typed. With [only] it is meant for one display and no other. */
    fun code(text: String, only: String? = null) = act { tryCode(text, only) }

    /** A display that knows us, or one of several with the same code. */
    fun display(id: String) = act { openDisplay(id) }

    /** Leaves the display, and takes what we show off it. */
    fun home() = act {
        leave()
        dropWish()
        remember(null)
        codeFailure = null
        askCodeLength()
    }

    /** The code is being typed again. */
    fun typing() = act { codeFailure = null }

    /** The system is asking what to share, or for permission. */
    fun choosing(source: Source) = act { beginWish(source, null) }

    /** The answer to [choosing]. When the person has changed their mind in the meantime, nobody needs it any more. */
    fun chosen(content: Content) = act {
        val wish = wish?.takeIf { it.isAsking && it.source == content.source }
        if (wish != null) wish.content = content else release(content)
    }

    /** Something that needs no question. */
    fun show(content: Content) = act { beginWish(content.source, content) }

    /** A file that is still being read. The person can go to a display in the meantime, and be let in. */
    fun show(reading: Reading) = act { beginWish(Source.FILE, null, reading) }

    /** What the file is called, as soon as that is known. */
    fun named(reading: Reading, name: String) = act { waitingFor(reading)?.name = name }

    fun read(reading: Reading, file: OutgoingFile) = act {
        val wish = waitingFor(reading) ?: return@act file.close()
        val content = Content.File(file)
        wish.content = content
        wish.name = content.name
        remember(content)
    }

    fun unreadable(reading: Reading, why: String) = act { if (waitingFor(reading) != null) fail(Failure(Reason.FILE_GONE, why)) }

    private fun waitingFor(reading: Reading) = wish?.takeIf { it.reading === reading && it.content == null }

    /** The person changed their mind while the system was asking. */
    fun choseNothing() = act { if (wish?.isAsking == true) dropWish() }

    /** The answer to [choosing] when this device cannot do its part. */
    fun failed(failure: Failure) = act { if (wish?.isAsking == true) fail(failure) }

    /** The feed has ended without being asked to. */
    fun feedEnded(feed: LiveFeed, note: Note? = null, failure: Failure? = null) = act {
        val shows = (visit?.cast?.content as? Content.Live)?.feed === feed
        val waits = (wish?.content as? Content.Live)?.feed === feed
        if (shows) endCast()
        if (waits) dropWish()
        if (!shows && !waits) return@act
        this.note = note
        failure?.let(::fail)
    }

    /** Drops what was about to be shown. */
    fun cancel() = act { cancelWish() }

    /** Yes to "Replace it?". */
    fun replace() = act {
        val wish = wish ?: return@act
        if (wish.replace == null) return@act
        wish.replace = null
        wish.takeover = visit?.someoneElses()
    }

    fun number(text: String) = act { visit?.answer(text) }

    /** A mirror is paused here: the display keeps the last picture. Everything else is paused there. */
    fun paused(paused: Boolean) = act {
        note = null
        val cast = visit?.cast
        if (cast != null && cast.isMirror) cast.hold(paused) else visit?.remote(if (paused) Command.Pause() else Command.Play())
    }

    fun seek(position: Long) = act {
        note = null
        visit?.remote(Command.Seek(position.coerceAtLeast(0)))
    }

    fun volume(level: Int? = null, muted: Boolean? = null) = act {
        note = null
        visit?.remote(Command.SetVolume(level?.coerceIn(0, 100), muted))
    }

    /** Takes off the display what is on it, and before that whatever of ours is on its way there. */
    fun stop() = act {
        note = null
        when {
            visit?.cast != null -> {
                dropWish()
                endCast()
            }
            wish != null -> cancelWish()
            else -> visit?.remote(Command.Stop())
        }
    }

    /** Calls [then] when everything that was asked for before is done, and [view] says so. */
    fun afterwards(then: () -> Unit) = loop.post(then)

    /** After trouble: the same display again. */
    fun retry() = act {
        failure = null
        note = null
        val visit = visit ?: return@act
        // A typed code cannot be used twice.
        if (visit.canComeBack) reopen() else leave()
    }

    /** After trouble: the same thing again. A screen has to be asked for by whoever has the button. */
    fun again() = act {
        failure = null
        val (source, content) = last ?: return@act reopen()
        if (content != null) beginWish(source, content) else reopen()
    }

    /** After trouble: back to the choice. */
    fun other() = act {
        failure = null
        note = null
        dropWish()
        reopen()
    }

    fun forget(id: String) = act { forgetDisplay(id) }

    /** The name of this device or its server has changed. */
    fun settingsChanged() = act {
        visit?.rename(about().name)
        askCodeLength()
    }

    /** The app came to the front. */
    fun hurry() = act {
        visit?.hurry()
        askCodeLength()
    }

    /** This device is on another network, or on one again. */
    fun networkChanged() = act {
        visit?.isApart = false
        visit?.hurry()
        visit?.cast?.networkChanged()
        askCodeLength()
    }

    /** The displays on this network. Nothing they say is proven. */
    fun nearby(all: Collection<DiscoveredReceiver>) = act {
        nearby = all.filter { it.compatible }.associateBy { it.receiver }
        visit?.let { visit -> addresses(visit.id).ifEmpty { null }?.let(visit::addresses) }
    }

    /** Says goodbye to the display. Nothing is left on it but a link that plays by itself. */
    fun close() = act {
        leave()
        dropWish()
        remember(null)
    }

    private fun act(work: () -> Unit) = loop.post {
        work()
        followUp()
    }

    // ---------------------------------------------------------------- after every event

    /** Hears what the display has to say, goes on with what the person wants, and tells the screens. */
    internal fun followUp() {
        hear()
        while (failure == null && goOn()) hear()
        alarm.set(visit?.deadline()) {
            visit?.late()
            followUp()
        }
        shown.value = describe()
    }

    private fun hear() {
        while (true) {
            val visit = visit ?: return
            when (val news = visit.poll() ?: return) {
                is SenderConnection.News.Event -> visit.hear(news.event)
                is SenderConnection.News.Paired -> keep(news.pairing)
                is SenderConnection.News.Forgotten -> drop(visit.id)
            }
        }
    }

    /** Starts what the person wants to show as soon as everything for it is there. Says whether it did anything. */
    private fun goOn(): Boolean {
        val visit = visit ?: return false
        val wish = wish ?: return false
        // Pressing "Share" is what the display may ask about, so the question can be on it while the person still chooses.
        if (!visit.isAccepted) return visit.proceed()
        val content = wish.content ?: return false
        if (visit.cast?.wish == wish.number || wish.replace != null || visit.capabilities == null) return false
        visit.begin(content, wish.number, wish.takeover)
        return true
    }

    // ---------------------------------------------------------------- getting to a display

    private fun openLink(text: String) {
        val link = Links.find(text) ?: text.trim()
        val read = try {
            readLink(link)
        } catch (error: ContrailException) {
            leave()
            return fail(Failure(Reason.BAD_LINK, error.toString()))
        }
        scanned[read.receiver] = read.addresses
        goTo(read.receiver, Way(LinkTarget.Link(link), scanned = true, onlyNearby = read.relay == null))
    }

    private fun openDisplay(id: String) {
        if (id in several) return useCode(id, severalCode)
        if (pairing(id) != null) goTo(id, null)
    }

    /** Looks for a display with this code. One call is one guess at one display. */
    private fun tryCode(text: String, only: String?) {
        if (Links.find(text) != null) return openLink(text)
        val number = ++codes
        several = emptyList()
        codeFailure = null
        val code = try {
            readCode(text)
        } catch (error: ContrailException) {
            codeFailure = Failure(Reason.BAD_CODE, error.toString())
            return
        }
        if (only != null) return useCode(only, text)
        several = nearby.values.filter { it.publicHalf == code.publicHalf }.map { it.receiver }
        severalCode = text
        checking = text
        val relay = about().relay
        val question = try {
            codeLookup(text, relay)
        } catch (error: ContrailException) {
            return lookedUp(null, Failure(Reason.NO_CONNECTION, error.toString()))
        }
        ask(question) { answer ->
            if (number != codes || checking == null) return@ask
            val site = site(relay)
            try {
                lookedUp(readCodeLookup(answer), null)
            } catch (error: LookupException) {
                lookedUp(
                    null,
                    when (error) {
                        is LookupException.NoSuchCode -> Failure(Reason.CODE_UNKNOWN, error.toString(), site)
                        is LookupException.RateLimited -> Failure(Reason.RELAY_BUSY, error.toString(), site, error.retryAfter)
                        else -> Failure(Reason.NO_CONNECTION, error.toString(), site)
                    },
                )
            }
        }
    }

    private fun lookedUp(found: String?, problem: Failure?) {
        checking = null
        if (found != null && found !in several) several = several + found
        // When someone on this network has it, the site need not know it.
        if (several.isEmpty()) codeFailure = problem
        // One code is never tried on several displays in turn. The person says which.
        else if (several.size == 1) useCode(several.single(), severalCode)
    }

    private fun useCode(id: String, code: String) {
        several = emptyList()
        val shown = readCode(code).display.split(' ')
        val display = nearby[id]
        // Its own server, if it says one. It may have none at all.
        val relay = if (display != null) display.relay else about().relay
        goTo(id, Way(LinkTarget.Code(code, id, relay, addresses(id)), scanned = false, onlyNearby = relay == null), shown)
    }

    private fun goTo(id: String, way: Way?, code: List<String>? = null) {
        leave()
        failure = null
        codeFailure = null
        several = emptyList()
        val next = Visit(this, id, way, code)
        visit = next
        next.connect()
    }

    /** Ends the visit, and takes what we show off the display. */
    private fun leave() {
        failure = null
        note = null
        checking = null
        codes++
        several = emptyList()
        val visit = visit ?: return
        if (visit.cast?.needsUs == true) endCast()
        visit.hangUp()
        this.visit = null
    }

    /** After trouble: a display that knows us is there again at once, so that people see what is on it. */
    private fun reopen() {
        visit?.takeUnless { it.isRunning }?.connect()
    }

    private fun askCodeLength() {
        val relay = about().relay
        if (codeLength?.first == relay && codeLength?.second != null) return
        codeLength = relay to null
        val question = try {
            relayInfoRequest(relay)
        } catch (_: ContrailException) {
            return
        }
        ask(question) { answer ->
            if (codeLength?.first == relay) codeLength = relay to answer?.let(::readRelayInfo)?.codeLength
        }
    }

    private fun ask(question: HttpRequest, hear: (HttpResponse?) -> Unit) {
        val request = try {
            Request.Builder().url(question.url).method(question.method, null).build()
        } catch (_: IllegalArgumentException) {
            return act { hear(null) }
        }
        quick.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = act { hear(null) }

            override fun onResponse(call: Call, response: Response) {
                val answer = try {
                    response.use { HttpResponse(it.code, it.header("Retry-After")?.toLongOrNull(), it.body.bytes()) }
                } catch (_: IOException) {
                    null
                }
                act { hear(answer) }
            }
        })
    }

    // ---------------------------------------------------------------- the displays we know

    internal fun pairing(id: String) = known.firstOrNull { it.receiver == id }

    internal fun addresses(id: String) = (nearby[id]?.addresses.orEmpty() + scanned[id].orEmpty()).distinct()

    internal fun keep(pairing: StoredPairing) {
        known = listOf(pairing) + known.filter { it.receiver != pairing.receiver }
        // A guest is one for as long as the app runs.
        if (!pairing.guest) vault.saveDisplay(pairing.receiver, pairing.data)
    }

    internal fun drop(id: String) {
        known = known.filter { it.receiver != id }
        vault.forgetDisplay(id)
    }

    internal fun connection(target: LinkTarget, hold: Boolean, onNews: () -> Unit) =
        SenderConnection(vault.identity, profile(), target, client, loop, hold, onNews)

    private fun profile() = about().let {
        DeviceProfile(
            it.name, it.kind, it.app,
            Capabilities(
                modes = listOf(CastMode.Url, CastMode.Mirror, CastMode.File),
                video = listOf(VideoCapability("h264", 1920, 1080, 60)), audio = listOf("opus"),
            ),
        )
    }

    private fun forgetDisplay(id: String) {
        if (visit?.id == id) leave()
        val pairing = pairing(id) ?: return
        drop(id)
        // The display is told, if it is there. If not, it keeps an entry that nobody has the keys for.
        lateinit var goodbye: SenderConnection
        goodbye = connection(LinkTarget.Paired(pairing.data, addresses(id)), hold = false) {
            while (true) {
                val news = goodbye.poll() ?: break
                if ((news as? SenderConnection.News.Event)?.event == SenderEvent.PhaseChanged(LinkPhase.READY)) goodbye.forget()
            }
        }
        loop.Alarm().set(loop.now + GOODBYE) { goodbye.disconnect() }
    }

    // ---------------------------------------------------------------- choosing what to show

    private fun beginWish(source: Source, content: Content?, reading: Reading? = null) {
        val before = wish
        failure = null
        note = null
        wish = PendingWish(++wishes, source, content, reading).apply {
            // Whoever saw the other's name next to the button has agreed to replace that cast.
            takeover = visit?.someoneElses()
        }
        if (content != null) remember(content) else replaceLast(source to null)
        before?.let(::letGo)
        reopen()
    }

    private fun dropWish() {
        val before = wish ?: return
        wish = null
        letGo(before)
    }

    private fun letGo(wish: PendingWish) {
        val content = wish.content
        if (content != null) release(content) else wish.reading?.dropped?.invoke()
    }

    /** Lets go of what nobody needs any more. */
    internal fun release(content: Content) {
        if (wish?.content !== content && visit?.cast?.content !== content && last?.second !== content) content.close()
    }

    private fun cancelWish() {
        dropWish()
        val visit = visit ?: return
        if (visit.isAccepted) {
            if (visit.cast?.isUp == false) endCast()
            return
        }
        // A typed code worked once. Coming back takes typing it again.
        val again = visit.again
        val id = visit.id
        leave()
        if (again != null) goTo(id, again)
    }

    internal fun fail(problem: Failure) {
        Log.error("something went wrong: ${problem.reason}, ${problem.detail}")
        dropWish()
        failure = problem
    }

    // ---------------------------------------------------------------- what a cast says

    /** What the person asked for is on the display. */
    internal fun isUp(cast: Cast) {
        if (wish?.number == cast.wish) wish = null
    }

    /** The display would have to end somebody else's cast for ours. */
    internal fun askToReplace(cast: Cast, owner: String) {
        val wish = wish?.takeIf { it.number == cast.wish } ?: return
        wish.replace = owner
        wish.takeover = null
    }

    /** Remembers what was shown, but not a screen: that would hold on to the permission to see it. */
    internal fun remember(content: Content?) = replaceLast(content?.let { it.source to it.takeUnless { it is Content.Live } })

    private fun replaceLast(next: Pair<Source, Content?>?) {
        val before = last?.second
        last = next
        before?.let(::release)
    }

    /** Our cast is over, and the display knows that already. */
    internal fun over(cast: Cast, why: Note?) {
        val visit = visit?.takeIf { it.cast === cast } ?: return
        visit.cast = null
        if (wish?.number == cast.wish) dropWish()
        cast.close()
        release(cast.content)
        note = why
    }

    /** Takes our cast off the display. */
    internal fun endCast() {
        val visit = visit ?: return
        val cast = visit.cast ?: return
        visit.cast = null
        visit.ask(Command.CloseSession(cast.sid))
        cast.close()
        release(cast.content)
    }

    internal fun say(note: Note) {
        this.note = note
    }

    // ---------------------------------------------------------------- what the screens show

    private fun scene(): Scene {
        if (failure != null) return Scene.TROUBLE
        val wish = wish
        if (wish?.isAsking == true) return Scene.CHOOSING
        val visit = visit ?: return if (several.size > 1 && checking == null) Scene.SEVERAL else Scene.HOME
        if (wish?.replace != null) return Scene.REPLACE
        return when {
            visit.approval == Visit.Approval.NUMBER -> Scene.NUMBER
            visit.approval == Visit.Approval.SCREEN -> Scene.APPROVE
            wish != null -> if (visit.approval == Visit.Approval.WAITING) Scene.QUEUE else Scene.SENDING
            visit.cast?.isMirror == true -> Scene.MIRROR
            visit.cast != null || visit.isPlaying -> Scene.REMOTE
            else -> Scene.READY
        }
    }

    private fun describe(): SendView {
        if (!ready) return SendView()
        val about = about()
        val visit = visit
        val cast = visit?.cast
        return SendView(
            ready = true,
            scene = scene(),
            site = site(about.relay),
            me = about.name,
            displays = known.map { describe(it.receiver) } + nearby.values.filter { pairing(it.receiver) == null }
                .sortedWith(compareBy({ it.name.lowercase() }, { it.receiver })).map { describe(it.receiver) },
            codeLength = codeLength?.second,
            checkingCode = checking != null,
            codeFailure = codeFailure,
            several = several.map(::describe),
            display = visit?.let { describe(it.id, it.name, it.kind) },
            code = visit?.code,
            found = visit?.found ?: false,
            askedUntil = visit?.askedUntil,
            checkingNumber = visit?.checkingNumber ?: false,
            numberWrong = visit?.numberWrong ?: false,
            modes = visit?.capabilities?.modes,
            playing = visit?.status,
            connected = visit?.connected ?: true,
            switchedOff = visit?.switchedOff ?: false,
            wish = wish?.let { Wish(it.source, it.name, it.content != null) },
            showing = cast?.takeIf { it.isUp }?.let { Showing(it.content.source, it.content.name, it.content, it.held, it.needsUs) },
            replace = wish?.replace,
            failure = failure,
            note = note,
            last = last?.first,
        )
    }

    private fun describe(id: String, name: String? = null, kind: DeviceKind? = null): Display {
        val display = nearby[id]
        val pairing = pairing(id)
        return Display(
            id = id,
            name = listOfNotNull(name, pairing?.name, display?.name).map(::plain).firstOrNull(String::isNotEmpty),
            kind = kind ?: pairing?.kind,
            known = pairing != null,
            nearby = display != null,
            half = display?.publicHalf,
        )
    }

    internal companion object {
        const val GOODBYE = 10_000L

        /** Names come from other people's devices: plain text, without characters that change the text around them. */
        fun plain(name: String) = name.replace(Regex("[\\p{Cc}\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]"), "").trim()

        /** A server as people read it. */
        fun site(relay: String): String = try {
            readRelayAddress(relay).host
        } catch (_: ContrailException) {
            relay
        }
    }
}
