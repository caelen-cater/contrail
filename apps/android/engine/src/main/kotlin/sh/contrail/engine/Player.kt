package sh.contrail.engine

import sh.contrail.core.IceServer
import sh.contrail.core.LoadOrder
import sh.contrail.core.RtcCandidate
import sh.contrail.core.RtcDescription
import sh.contrail.core.VolumeLevel

/**
 * What plays. It knows nothing about senders, codes or sessions: it does what it is told, and
 * reports what comes of it.
 *
 * Every call comes from the engine's thread, and none may wait for anything.
 */
interface Player {
    /** Loads something in place of what there was. */
    fun load(order: LoadOrder, report: (MediaEvent) -> Unit)

    fun play()

    fun pause()

    fun seek(position: Long)

    fun volume(volume: VolumeLevel)

    /** Answers the offer of a mirror, or of the data channel that a file comes over. */
    fun offer(offer: RtcDescription, servers: List<IceServer>, report: (MediaEvent) -> Unit)

    fun candidate(candidate: RtcCandidate)

    /** The cast is over or has failed. What it said last may still be on its way. */
    fun stop()
}

sealed interface MediaEvent {
    data class Answer(val generation: Long, val sdp: String) : MediaEvent

    data class Refused(val generation: Long, val detail: String) : MediaEvent

    data class Candidate(val generation: Long, val candidate: String, val mid: String?, val line: Int?) : MediaEvent

    /** The media connection came up or went down. */
    data class Connected(val up: Boolean) : MediaEvent

    /** Data is coming in, however slowly. */
    data object Data : MediaEvent

    data object FirstFrame : MediaEvent

    /** There is only sound. */
    data object NoPicture : MediaEvent

    data class Playing(val state: PlayState, val progress: Progress) : MediaEvent

    data object Ended : MediaEvent

    data class Failed(val kind: FailureKind, val detail: String) : MediaEvent
}

enum class PlayState { LOADING, BUFFERING, PLAYING, PAUSED }

data class Progress(
    val position: Long = 0,
    val duration: Long? = null,
    val live: Boolean = false,
    val seekable: Boolean = false,
)

enum class FailureKind { LOAD, FORMAT, DRM, CONNECTION }

/** The pictures that a receiver shows, by the end of the address when nothing else says so. */
fun LoadOrder.isImage(): Boolean = mime?.startsWith("image/") ?: false
