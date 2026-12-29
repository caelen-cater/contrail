package sh.contrail.engine.sending

import sh.contrail.core.CastMode
import sh.contrail.core.CastStatus
import sh.contrail.core.DeviceKind
import sh.contrail.core.HiddenReason
import sh.contrail.core.PlaybackState

/** What a person is looking at. The same as in the web sender, and one of our own. */
enum class Scene {
    /** Pick a display, scan its code, or type it. */
    HOME,

    /** Several displays have the code that was typed. */
    SEVERAL,

    /** Pick what to show. */
    READY,

    /** The system is asking what to share. */
    CHOOSING,

    /** The display is asking about someone else. */
    QUEUE,

    /** Someone at the display has to say yes. */
    APPROVE,

    /** The display shows a number to type here. */
    NUMBER,

    /** Someone else is showing something. */
    REPLACE,
    SENDING,

    /** Our screen or camera is up. */
    MIRROR,

    /** Something with a play button is up, ours or not. */
    REMOTE,
    TROUBLE,
}

enum class Source { SCREEN, CAMERA, FILE, LINK }

/** Everything the screens show, and nothing they have to work out. All of it is told every time. */
data class SendView(
    /** What this device knows has been read. Nothing should be drawn before. */
    val ready: Boolean = false,
    val scene: Scene = Scene.HOME,
    /** The site that typed codes belong to. */
    val site: String = "",
    /** What displays call this device. */
    val me: String = "",
    /** Those that know us first, then the others on this network. */
    val displays: List<Display> = emptyList(),
    val codeLength: Int? = null,
    val checkingCode: Boolean = false,
    val codeFailure: Failure? = null,
    val several: List<Display> = emptyList(),

    /** The display that we are talking to. */
    val display: Display? = null,
    /** The two groups of the code that led there, as the display shows them. */
    val code: List<String>? = null,
    val found: Boolean = false,
    /** When the question on the display goes away, on the clock of the loop. */
    val askedUntil: Long? = null,
    val checkingNumber: Boolean = false,
    val numberWrong: Boolean = false,
    /** What the display can do. Nothing until it has said it. */
    val modes: List<CastMode>? = null,
    val playing: Playing? = null,
    /** False while a lost connection is being made again. */
    val connected: Boolean = true,
    /** The display has said that it is being switched off, which is why the connection is gone. */
    val switchedOff: Boolean = false,

    val wish: Wish? = null,
    val showing: Showing? = null,
    /** Who shows something that ours would replace. */
    val replace: String? = null,
    val failure: Failure? = null,
    val note: Note? = null,
    /** What was shown last, for "Try again". */
    val last: Source? = null,
) {
    /**
     * What the display needs of this device, now or as soon as it says yes. The app has to be kept going for that, and
     * for nothing else. What was shared from another app waits for a display first.
     */
    val needed: Source? get() = showing?.takeIf { it.needsUs }?.source ?: wish?.takeIf { display != null }?.source?.takeIf { it != Source.LINK }
}

data class Display(
    val id: String,
    /** Nothing until it has said it. */
    val name: String?,
    val kind: DeviceKind?,
    /** It lets us in without a code. */
    val known: Boolean,
    /** It is on this network. */
    val nearby: Boolean,
    /** The first half of its code, so that nobody has to type it. */
    val half: String?,
)

data class Wish(
    val source: Source,
    /** What a file or a link is called. */
    val name: String?,
    /** Whether it is there, and not still being chosen or read. */
    val chosen: Boolean,
)

data class Showing(
    val source: Source,
    val name: String?,
    val content: Content,
    val held: Boolean,
    /** The display needs this device for it. A link plays on by itself. */
    val needsUs: Boolean,
)

/** One line about what just happened. */
enum class Note {
    /** Something else took the place of ours. */
    REPLACED,
    STOPPED,
    STOPPED_THERE,
    TIMED_OUT,

    /** The screen was locked, or the system ended the sharing for another reason of its own. */
    ENDED_HERE,

    /** The display cannot do that with what is on. */
    NOT_POSSIBLE,
    NO_REACTION,
}

data class Playing(
    val state: PlaybackState,
    /** Nothing when nothing is on. */
    val mode: CastMode?,
    val ours: Boolean,
    val owner: String?,
    val title: String?,
    val mime: String?,
    val duration: Long?,
    /** Milliseconds, as it was at [at], on the clock of the loop. */
    val position: Long,
    val at: Long,
    val live: Boolean,
    val seekable: Boolean,
    val level: Int,
    val muted: Boolean,
    /** Something else covers it, or the display is off. */
    val hidden: HiddenReason?,
) {
    /** A still picture: nothing to pause, to seek in or to hear. */
    val isPicture: Boolean get() = mime?.startsWith("image/") == true

    val isRunning: Boolean get() = state == PlaybackState.PLAYING || state == PlaybackState.BUFFERING || state == PlaybackState.LOADING || state == PlaybackState.CONNECTING

    /** Where it is now. A display says where it was, and it goes on from there. */
    fun positionAt(now: Long): Long {
        val gone = if (state == PlaybackState.PLAYING && !live) (now - at).coerceAtLeast(0) else 0
        return (position + gone).coerceAtMost(duration ?: Long.MAX_VALUE)
    }

    internal companion object {
        fun of(status: CastStatus, at: Long, me: String) = Playing(
            state = status.state,
            mode = status.session?.mode,
            ours = status.session?.owner == me,
            owner = status.session?.ownerName,
            title = status.media?.title,
            mime = status.media?.mime,
            duration = status.media?.duration,
            position = status.media?.position ?: 0,
            at = at,
            live = status.media?.live ?: false,
            seekable = status.media?.seekable ?: false,
            level = status.volume.level,
            muted = status.volume.muted,
            hidden = status.hidden,
        )
    }
}
