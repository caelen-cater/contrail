package sh.contrail.engine

/** What the screens in front of the video are showing right now. */
enum class Shown { HOME, BLACK, CAST }

enum class Phase(
    /** What the screens have to show in this phase. */
    val wants: Shown,
) {
    HOME(Shown.HOME),
    STARTING(Shown.BLACK),
    LIVE(Shown.CAST),
    ENDING(Shown.BLACK),
}

/**
 * Decides what is on the display and when it changes hands.
 *
 * The screens animate between home, black and the cast. Video is put in place or taken away only
 * while they say that they are black, so nobody sees it happen. This is `director.rs` of the
 * receiver for Linux, without the pages of others that it can show.
 */
class Director {
    private enum class Cast {
        NONE,

        /** There is a cast, and nothing to see yet. */
        WAITING,

        /** Its first picture is there. */
        READY,

        /** It has no picture. The display stays black and says what is playing. */
        SOUND_ONLY,
    }

    private var cast = Cast.NONE
    private var shown = Shown.HOME
    private var askedAt: Long? = null

    var phase = Phase.HOME
        private set

    /** Whether video is on the display, or was left there until the black covers it. */
    var videoOn = false
        private set

    val soundOnly get() = cast == Cast.SOUND_ONLY

    /** Screens that hang must not keep a cast off the display. */
    val deadline: Long? get() = askedAt?.plus(PATIENCE)

    fun castStarted(now: Long) {
        cast = Cast.WAITING
        settle(now)
    }

    fun pictureReady(now: Long) {
        if (cast == Cast.NONE) return
        cast = Cast.READY
        settle(now)
    }

    fun soundOnly(now: Long) {
        if (cast != Cast.WAITING) return
        cast = Cast.SOUND_ONLY
        settle(now)
    }

    /** The cast failed or starts over. Its last picture goes, and it is still a cast. */
    fun pictureGone(now: Long) {
        if (cast == Cast.NONE) return
        cast = Cast.WAITING
        settle(now)
    }

    fun castEnded(now: Long) {
        cast = Cast.NONE
        settle(now)
    }

    fun screensShow(what: Shown, now: Long) {
        shown = what
        settle(now)
    }

    fun tick(now: Long) {
        if (deadline?.let { now >= it } == true) {
            Log.info("the screens did not answer in the phase $phase, going on without them")
            screensShow(phase.wants, now)
        }
    }

    private fun settle(now: Long) {
        val wantsVideo = cast == Cast.READY
        if (shown == Shown.BLACK) videoOn = wantsVideo
        val next = when {
            cast == Cast.NONE && !videoOn -> Phase.HOME
            cast == Cast.READY && videoOn -> Phase.LIVE
            videoOn -> Phase.ENDING
            else -> Phase.STARTING
        }
        if (next != phase) {
            phase = next
            askedAt = now
        }
        if (shown == phase.wants) askedAt = null
    }

    private companion object {
        const val PATIENCE = 1_600L
    }
}
