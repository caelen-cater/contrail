package sh.contrail.engine

import kotlin.math.abs
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient
import sh.contrail.core.Advertisement
import sh.contrail.core.ApprovalRule
import sh.contrail.core.AskBy
import sh.contrail.core.Capabilities
import sh.contrail.core.CastMode
import sh.contrail.core.CastStatus
import sh.contrail.core.ContrailException
import sh.contrail.core.DeviceKind
import sh.contrail.core.DeviceProfile
import sh.contrail.core.ErrorCode
import sh.contrail.core.HttpResponse
import sh.contrail.core.LoadOrder
import sh.contrail.core.OfferProblem
import sh.contrail.core.PairedDevice
import sh.contrail.core.PlaybackState
import sh.contrail.core.PlayerOrder
import sh.contrail.core.PlayerReport
import sh.contrail.core.PlayerState
import sh.contrail.core.Policy
import sh.contrail.core.Prompt
import sh.contrail.core.Receiver
import sh.contrail.core.ReceiverEvent
import sh.contrail.core.ReceiverOutput
import sh.contrail.core.ReceiverSettings
import sh.contrail.core.RelayState
import sh.contrail.core.RtcCandidate
import sh.contrail.core.RtcDescription
import sh.contrail.core.VolumeLevel
import sh.contrail.core.defaultPort
import sh.contrail.core.defaultSettings

/**
 * A complete receiver without its pixels. The engine decides who may do what, the player plays,
 * the director says what is on the display, and [view] is what the screens show of it.
 *
 * This is the shape of `apps/receiver-linux/src/app.rs`. One loop owns all of it.
 */
class ReceiverHost(
    private val loop: Loop,
    private val vault: Vault,
    private val settings: SettingsStore,
    private val player: Player,
    private val client: OkHttpClient,
    private val about: About,
    private val network: Network,
    private val wallClock: () -> Long = System::currentTimeMillis,
) {
    data class About(val app: String, val kind: DeviceKind, val capabilities: Capabilities)

    /** What the system knows about the network. */
    interface Network {
        /** The addresses of this device that others on its network can reach. */
        fun addresses(): List<String>

        /** Tells the network where this receiver is. It replaces the last one. */
        fun announce(advertisement: Advertisement, port: Int)

        fun hide()
    }

    private val shown = MutableStateFlow(View(name = settings.values.value.name))
    val view: StateFlow<View> = shown.asStateFlow()

    private val known = MutableStateFlow(emptyList<PairedDevice>())

    /** The devices that may cast without asking. */
    val devices: StateFlow<List<PairedDevice>> = known.asStateFlow()

    private var running: Running? = null

    fun start() = loop.post { if (running == null) running = Running().also { it.begin() } }

    /** Says goodbye to everyone. Nothing is left running, and [start] begins again. */
    fun stop() = loop.post {
        running?.end()
        running = null
    }

    /** The app came to the front, or the network is back: connect now and not at the next try. */
    fun hurry() = act { engine.hurry(now) }

    fun networkChanged() = act { networkChanged() }

    /** A button was pressed or the screen was touched, so questions may have buttons from now on. */
    fun input() = act { input() }

    /** What the screens show, after each of their transitions. */
    fun screensShow(what: Shown) = act { director.screensShow(what, now) }

    fun answer(prompt: Long, allow: Boolean, remember: Boolean) = act { answer(prompt, allow, remember) }

    fun endCast() = act { engine.endSession(now) }

    /** Play or pause, from a button on the display itself. */
    fun togglePlay() = act { togglePlay() }

    /** For remotes with a key for each. */
    fun play(on: Boolean) = act { play(on) }

    fun seekBy(milliseconds: Long) = act { seekBy(milliseconds) }

    fun changeCode() = act { engine.rotate(now) }

    fun forget(device: String) = act { engine.forgetDevice(now, device) }

    /** The settings have changed. */
    fun settingsChanged() = act { apply(settings.values.value) }

    /** The display went to sleep or woke up. */
    fun display(on: Boolean) = act { engine.display(now, on) }

    private fun act(work: Running.() -> Unit) = loop.post {
        running?.let {
            it.keepTime()
            it.work()
            it.followUp()
        }
    }

    private val now get() = loop.now

    private inner class Cast(val mode: CastMode, val by: String, var title: String?) {
        var load: Long? = null
        var failed: ErrorCode? = null
        var state = PlayState.LOADING
        var progress = Progress()
        var progressAt = now
    }

    private inner class Running : Wire.Events {
        val director = Director()
        private val alarm = loop.Alarm()
        private val wire = Wire(loop, client, this)
        private val server = LocalServer { socket -> loop.post { adopt(socket) } }
        private val port = server.start(defaultPort())
        private var applied = settings.values.value
        private var addresses = network.addresses().map { "$it:$port" }
        val engine = vault.identity.let { identity ->
            try {
                engine(identity, vault.receiverState())
            } catch (error: ContrailException.DamagedState) {
                Log.error("what this display knew about others is damaged, so everyone has to ask again", error)
                engine(identity, null)
            }
        }
        private var offer = engine.offer()
        private var relay = engine.relayState()
        private var status: CastStatus = engine.status(now)
        private var prompt: Prompt? = null
        private var cast: Cast? = null
        private var pictured = false

        /** The player still has what the last cast has left. It goes when black covers it, or when something else comes. */
        private var stale = false

        /** Whether a key has reached this display. Then a question can be answered here, also one that began with a number. */
        private var touched = false

        /** An offer waits here for the servers that its answer needs. */
        private var offered: Pair<RtcDescription, MutableList<RtcCandidate>>? = null
        private var codeUntil: Long? = null
        private var saveVolumeAt: Long? = null
        private var lookAt = now + LOOK_EVERY

        /** How far the clock on the wall is ahead of the one of the loop, as the engine knows it. */
        private var ahead = wallClock() - now
        private val weather = WeatherWatch()
        private val forecasts = WeatherService(client)
        private var over = false

        fun begin() {
            weather.set(now, subject(applied))
            known.value = engine.devices()
            followUp()
        }

        fun end() {
            over = true
            engine.shutDown(now)
            drain()
            player.stop()
            network.hide()
            alarm.set(null) {}
            engine.close()
            // Closing takes the last frames along, but only if they get a moment to leave.
            Thread { Thread.sleep(500); server.close() }.start()
            // Whoever starts it again at once wants the same port, and must not see what was on before.
            server.stopListening()
            shown.value = View(name = applied.name)
        }

        private fun engine(identity: ByteArray, state: ByteArray?) = Receiver(
            identity = identity,
            profile = DeviceProfile(applied.name, about.kind, about.app, about.capabilities),
            settings = receiverSettings(applied),
            state = state,
            now = now,
            wallClock = wallClock(),
        )

        /** A television without a battery starts in the past, and gets its time from the network a moment later. */
        fun keepTime() {
            val wall = wallClock()
            if (abs(wall - now - ahead) < CLOCK_SLACK) return
            ahead = wall - now
            engine.setWallClock(now, wall)
        }

        private fun receiverSettings(settings: Settings): ReceiverSettings {
            val usual = defaultSettings()
            return usual.copy(
                relay = settings.relay.ifBlank { null },
                policy = policy(settings),
                addresses = addresses,
                volume = VolumeLevel(settings.volume, false),
            )
        }

        private fun policy(settings: Settings) = Policy(
            approval = when (settings.approval) {
                Approval.ONSCREEN -> ApprovalRule.ONSCREEN
                Approval.OPEN -> ApprovalRule.OPEN
                Approval.ALLOWLIST -> ApprovalRule.ALLOWLIST
            },
            rotateCode = settings.rotateCode,
            remember = settings.remember,
            askBy = AskBy.AUTO,
        )

        /** With the weather off nobody is asked for it, and the sky has fair weather of its own. */
        private fun subject(settings: Settings) = settings.place?.takeIf { settings.weather != WeatherDetail.OFF }?.let {
            WeatherWatch.Subject(it, WeatherService.readsFahrenheit(settings.unit, it.country))
        }

        fun apply(next: Settings) {
            val last = applied
            applied = next
            if (next.name != last.name) engine.setName(now, next.name)
            if (next.relay != last.relay) {
                try {
                    engine.setRelay(now, next.relay.ifBlank { null })
                } catch (error: ContrailException) {
                    Log.error("the address of the server was refused", error)
                }
            }
            engine.setPolicy(now, policy(next))
            weather.set(now, subject(next))
        }

        fun input() {
            engine.input()
            touched = true
            if (director.phase == Phase.LIVE) codeUntil = now + CODE_AFTER_INPUT
        }

        fun answer(prompt: Long, allow: Boolean, remember: Boolean) {
            engine.answer(now, prompt, allow, remember)
            // The key that answers has not asked for the code, which would lie over what is on.
            codeUntil = null
        }

        fun networkChanged() {
            addresses = network.addresses().map { "$it:$port" }
            engine.setAddresses(now, addresses)
            engine.hurry(now)
            weather.tryAgain(now)
            network.announce(engine.advertisement(), port)
        }

        fun togglePlay() = play(cast?.state == PlayState.PAUSED)

        fun play(on: Boolean) {
            when (cast?.state) {
                null, PlayState.LOADING -> {}
                else -> if (on) player.play() else player.pause()
            }
        }

        fun seekBy(milliseconds: Long) {
            val cast = cast ?: return
            if (!cast.progress.seekable) return
            val here = position(cast)
            player.seek((here + milliseconds).coerceIn(0, cast.progress.duration ?: Long.MAX_VALUE))
        }

        private fun position(cast: Cast) =
            cast.progress.position + if (cast.state == PlayState.PLAYING) now - cast.progressAt else 0

        /** After every event: does what the engine and the director want, and tells the screens. */
        fun followUp() {
            if (over) return
            drain()
            // Black has covered the last picture of a cast that is over, so it can go now.
            if (pictured && !director.videoOn && cast == null) clear()
            pictured = director.videoOn
            publish()
            val deadline = listOfNotNull(engine.deadline(), director.deadline, weather.deadline, codeUntil, saveVolumeAt, lookAt).min()
            alarm.set(deadline) {
                tick()
                followUp()
            }
        }

        private fun clear() {
            player.stop()
            stale = false
        }

        private fun tick() {
            if (over) return
            keepTime()
            engine.tick(now)
            director.tick(now)
            weather.tick(now)?.let { question ->
                forecasts.ask(question.subject) { report, problem ->
                    act {
                        if (report != null) weather.answered(now, question.round, report)
                        else weather.failed(now, question.round, problem ?: WeatherProblem.UNREADABLE)
                    }
                }
            }
            if (codeUntil?.let { now >= it } == true) codeUntil = null
            if (saveVolumeAt?.let { now >= it } == true) {
                saveVolumeAt = null
                settings.change { it.copy(volume = status.volume.level) }
            }
            if (now >= lookAt) {
                // Not every change of the network is announced to an app.
                lookAt = now + LOOK_EVERY
                if (network.addresses().map { "$it:$port" } != addresses) networkChanged()
            }
        }

        private fun drain() {
            while (true) {
                when (val output = engine.poll() ?: break) {
                    is ReceiverOutput.Open -> wire.open(output.socket, output.url)
                    is ReceiverOutput.SendBinary -> wire.send(output.socket, output.data)
                    is ReceiverOutput.SendText -> wire.send(output.socket, output.text)
                    is ReceiverOutput.Close -> wire.close(output.socket, output.code)
                    is ReceiverOutput.Http -> wire.http(output.request)
                    is ReceiverOutput.Store -> vault.saveReceiverState(output.state)
                    is ReceiverOutput.Event -> event(output.event)
                }
            }
        }

        // ------------------------------------------------------------ the engine

        private fun event(event: ReceiverEvent) {
            when (event) {
                is ReceiverEvent.RelayChanged -> {
                    Log.info("the server: ${event.state.javaClass.simpleName}")
                    relay = event.state
                }
                is ReceiverEvent.OfferChanged -> {
                    offer = event.offer
                    if (!over) network.announce(engine.advertisement(), port)
                }
                is ReceiverEvent.PromptChanged -> prompt = event.prompt
                is ReceiverEvent.PromptClosed -> if (prompt?.id == event.id) prompt = null
                is ReceiverEvent.Player -> play(event.order)
                is ReceiverEvent.StatusChanged -> status = event.status
                is ReceiverEvent.DevicesChanged -> known.value = engine.devices()
                is ReceiverEvent.IceServersReady -> offered?.let { (offer, candidates) ->
                    offered = null
                    if (stale) clear()
                    player.offer(offer, event.servers, reporter(cast, null))
                    candidates.forEach(player::candidate)
                }
                is ReceiverEvent.RelayToken -> {}
            }
        }

        private fun play(order: PlayerOrder) {
            when (order) {
                is PlayerOrder.Open -> {
                    offered = null
                    // A new cast takes the place of the last one, whose sound must not go on under it.
                    if (cast != null) clear()
                    cast = Cast(order.mode, order.ownerName, order.title)
                    director.castStarted(now)
                }
                is PlayerOrder.Load -> load(order.media)
                is PlayerOrder.Play -> {
                    Log.info("the core lets it play")
                    player.play()
                }
                is PlayerOrder.Pause -> {
                    Log.info("the core pauses it")
                    player.pause()
                }
                is PlayerOrder.Seek -> player.seek(order.position)
                is PlayerOrder.SetVolume -> {
                    player.volume(order.volume)
                    // Someone who drags a slider should not wear out the memory of the device.
                    saveVolumeAt = now + SAVE_VOLUME_AFTER
                }
                is PlayerOrder.AnswerRtc -> {
                    offered = order.offer to mutableListOf()
                    engine.fetchIceServers(now)
                }
                is PlayerOrder.AddCandidate -> offered?.second?.add(order.candidate) ?: player.candidate(order.candidate)
                is PlayerOrder.Halt -> {
                    clear()
                    cast?.failed = order.code
                    director.pictureGone(now)
                }
                is PlayerOrder.Close -> {
                    Log.info("the cast is over: ${order.reason.javaClass.simpleName}")
                    cast = null
                    offered = null
                    director.castEnded(now)
                    // The last picture stays until black covers it. The sound does not.
                    if (director.videoOn) {
                        player.pause()
                        stale = true
                    } else {
                        clear()
                    }
                }
            }
        }

        private fun load(order: LoadOrder) {
            val cast = cast ?: return
            if (cast.load != null) director.pictureGone(now)
            cast.load = order.load
            cast.title = order.title ?: cast.title
            cast.failed = null
            cast.state = PlayState.LOADING
            cast.progress = Progress(seekable = !order.isImage())
            cast.progressAt = now
            if (stale) clear()
            player.load(order, reporter(cast, order.load))
        }

        /** Takes what the player says, for as long as it is about what is on now. */
        private fun reporter(of: Cast?, load: Long?): (MediaEvent) -> Unit = { event ->
            act { if (of != null && cast === of && (load == null || of.load == load)) media(of, event) }
        }

        // ------------------------------------------------------------ the player

        private fun media(cast: Cast, event: MediaEvent) {
            when (event) {
                is MediaEvent.Answer -> engine.rtcAnswer(now, event.generation, event.sdp)
                is MediaEvent.Refused -> {
                    Log.error("the offer was refused: ${event.detail}")
                    engine.rtcRefuse(now, event.generation, event.detail)
                }
                is MediaEvent.Candidate -> engine.rtcCandidate(now, event.generation, event.candidate, event.mid, event.line)
                is MediaEvent.Connected -> engine.rtcConnected(now, event.up)
                is MediaEvent.Data -> engine.playerData(now)
                is MediaEvent.FirstFrame -> director.pictureReady(now)
                is MediaEvent.NoPicture -> director.soundOnly(now)
                is MediaEvent.Playing -> {
                    cast.state = event.state
                    cast.progress = event.progress
                    cast.progressAt = now
                    report(
                        cast,
                        when (event.state) {
                            PlayState.LOADING -> PlayerState.Loading
                            PlayState.BUFFERING -> PlayerState.Buffering
                            PlayState.PLAYING -> PlayerState.Playing
                            PlayState.PAUSED -> PlayerState.Paused
                        },
                    )
                }
                is MediaEvent.Ended -> report(cast, PlayerState.Ended)
                is MediaEvent.Failed -> {
                    Log.error("the player gave up: ${event.kind}, ${event.detail}")
                    val code = when (event.kind) {
                        FailureKind.LOAD -> ErrorCode.LoadFailed
                        FailureKind.FORMAT -> ErrorCode.Format
                        FailureKind.DRM -> ErrorCode.Drm
                        FailureKind.CONNECTION -> ErrorCode.RtcFailed
                    }
                    cast.failed = code
                    director.pictureGone(now)
                    report(cast, PlayerState.Failed(code, event.detail))
                }
            }
        }

        private fun report(cast: Cast, state: PlayerState) = engine.player(
            now,
            PlayerReport(
                load = cast.load,
                state = state,
                position = cast.progress.position,
                duration = cast.progress.duration,
                live = cast.progress.live,
                seekable = cast.progress.seekable,
            ),
        )

        // ------------------------------------------------------------ the network

        private fun adopt(socket: DirectSocket) {
            if (over) return socket.close(1001)
            wire.adopt(engine.acceptDirect(now), socket)
            followUp()
        }

        override fun opened(socket: Long) = heard { engine.opened(now, socket) }

        override fun binary(socket: Long, data: ByteArray) = heard { engine.binary(now, socket, data) }

        override fun text(socket: Long, text: String) = heard { engine.text(now, socket, text) }

        override fun closed(socket: Long, code: Int?) = heard { engine.closed(now, socket, code) }

        override fun answered(id: Long, response: HttpResponse?) = heard { engine.httpDone(now, id, response) }

        private fun heard(work: () -> Unit) {
            if (over) return
            keepTime()
            work()
            followUp()
        }

        // ------------------------------------------------------------ what people see

        private fun publish() {
            val live = director.phase == Phase.LIVE
            shown.value = View(
                name = applied.name,
                phase = director.phase,
                pairing = pairing(),
                cast = cast?.let {
                    View.Cast(
                        by = it.by,
                        title = it.title,
                        live = it.mode == CastMode.Mirror || it.progress.live,
                        soundOnly = director.soundOnly,
                        paused = status.state == PlaybackState.PAUSED,
                        busy = status.state == PlaybackState.LOADING || status.state == PlaybackState.BUFFERING || status.state == PlaybackState.CONNECTING,
                        position = it.progress.position,
                        duration = it.progress.duration,
                        at = it.progressAt,
                    )
                },
                approval = prompt?.let { View.Approval(it.id, it.name, it.kind, it.number.takeUnless { touched }, it.expiresAt, it.waiting) },
                notice = notice(),
                code = live && (applied.codeDuringCast || codeUntil != null),
                weather = weather.now(now),
            )
        }

        private fun pairing(): View.Pairing {
            val problem = when (offer.problem) {
                OfferProblem.CONNECTING -> View.Problem.CONNECTING
                OfferProblem.OFFLINE -> View.Problem.OFFLINE
                OfferProblem.LOCKED -> View.Problem.LOCKED
                null -> null
            }
            // A code that only works for apps nearby would send everyone else to a page that cannot find it.
            val usable = problem != View.Problem.CONNECTING && problem != View.Problem.OFFLINE
            val last = shown.value.pairing
            val url = offer.url?.takeIf { usable }
            return View.Pairing(
                code = offer.code?.takeIf { usable }?.split(' '),
                site = offer.site,
                url = url,
                qr = if (url == last.url) last.qr else url?.let(QrMatrix::of),
                problem = problem,
            )
        }

        private fun notice(): View.Notice? = when (cast?.failed) {
            null -> when (relay) {
                is RelayState.Replaced -> View.Notice.COPY
                is RelayState.Refused -> View.Notice.REFUSED
                else -> null
            }
            is ErrorCode.Drm -> View.Notice.PROTECTED
            is ErrorCode.Format -> View.Notice.FORMAT
            is ErrorCode.RtcFailed -> View.Notice.LOST
            else -> View.Notice.LOAD
        }
    }

    private companion object {
        /** How long the code stays over a cast after a button was pressed. */
        const val CODE_AFTER_INPUT = 15_000L
        const val SAVE_VOLUME_AFTER = 3_000L
        const val LOOK_EVERY = 20_000L

        /** Both clocks are read one after the other, and one of them is set by a few milliseconds now and then. */
        const val CLOCK_SLACK = 1_000L
    }
}
