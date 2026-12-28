package sh.contrail.engine

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import sh.contrail.core.IceServer
import sh.contrail.core.LoadOrder
import sh.contrail.core.RtcCandidate
import sh.contrail.core.RtcDescription
import sh.contrail.core.VolumeLevel

/** A player that only pretends: everything loads in a moment and is a minute long. It shows nothing and fetches nothing. */
class PretendPlayer : Player {
    private val thread = Executors.newSingleThreadScheduledExecutor { Thread(it, "pretend-player").apply { isDaemon = true } }
    private var report: ((MediaEvent) -> Unit)? = null
    private var playing = false
    private var position = 0L
    private var since = 0L

    @Volatile
    var volume: VolumeLevel? = null

    /** What it was told to play last. */
    @Volatile
    var last: LoadOrder? = null
        private set

    init {
        thread.scheduleWithFixedDelay({ if (playing) tell() }, 1, 1, TimeUnit.SECONDS)
    }

    override fun load(order: LoadOrder, report: (MediaEvent) -> Unit) = run {
        this.report = report
        last = order
        position = order.startAt
        since = now()
        playing = !order.paused
        thread.schedule({
            report(MediaEvent.Data)
            report(MediaEvent.FirstFrame)
            tell()
        }, 100, TimeUnit.MILLISECONDS)
    }

    override fun play() = run {
        if (!playing) since = now()
        playing = true
        tell()
    }

    override fun pause() = run {
        position = here()
        playing = false
        tell()
    }

    /** Cannot go on with what it plays. */
    fun fail(kind: FailureKind) = run {
        playing = false
        report?.invoke(MediaEvent.Failed(kind, "it only pretends"))
    }

    override fun seek(position: Long) = run {
        this.position = position
        since = now()
        tell()
    }

    override fun volume(volume: VolumeLevel) {
        this.volume = volume
    }

    /** How often it had been stopped when the last offer came. */
    @Volatile
    var stopsBeforeOffer: Int? = null
        private set

    /** Whether it says that it sees the screen of the other side. */
    @Volatile
    var mirrors = false

    /** Which media connections of one cast it has been offered. */
    val offers = CopyOnWriteArrayList<Long>()

    override fun offer(offer: RtcDescription, servers: List<IceServer>, report: (MediaEvent) -> Unit) {
        stopsBeforeOffer = stops
        offers += offer.generation
        if (mirrors) return run {
            for (event in listOf(MediaEvent.Answer(offer.generation, "v=0\r\n"), MediaEvent.Connected(true), MediaEvent.Data, MediaEvent.FirstFrame)) report(event)
        }
        report(MediaEvent.Refused(offer.generation, "a pretend player has no camera to look through"))
    }

    override fun candidate(candidate: RtcCandidate) {}

    @Volatile
    var stops = 0
        private set

    override fun stop() {
        stops++
        run { report = null }
    }

    private fun run(work: () -> Unit) = thread.execute(work)

    private fun now() = System.nanoTime() / 1_000_000

    private fun here() = position + if (playing) now() - since else 0

    private fun tell() {
        report?.invoke(MediaEvent.Playing(if (playing) PlayState.PLAYING else PlayState.PAUSED, Progress(here(), 60_000, live = false, seekable = true)))
    }
}
