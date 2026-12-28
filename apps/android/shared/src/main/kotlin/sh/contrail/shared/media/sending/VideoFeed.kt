package sh.contrail.shared.media.sending

import kotlin.math.abs
import kotlin.math.roundToInt
import org.webrtc.VideoSource
import sh.contrail.engine.sending.LiveFeed

/** A screen or a camera, for as many connections as one cast needs. */
internal interface VideoFeed : LiveFeed {
    val source: VideoSource
    val isScreen: Boolean
    val hasSound: Boolean

    /** Keeps the picture within what the display takes, and gives its size. */
    fun within(width: Int, height: Int, fps: Int): Pair<Int, Int>

    /** Sends the last picture once more, for someone who has none yet. */
    fun again()
}

/** Finds the size to film a screen at. */
internal object Sizes {
    /**
     * The largest size within the limits that has the shape of the screen. Encoders want both sides in steps of 16
     * pixels, and a size that is a little smaller but has the right shape shows no black edge. The width goes in steps
     * of 32: with others, one picture in four came black or slanted out of an emulator, as from a buffer whose rows are
     * longer than its reader thinks.
     */
    fun fit(width: Int, height: Int, mostWide: Int, mostHigh: Int): Pair<Int, Int> {
        val scale = minOf(1.0, mostWide / width.toDouble(), mostHigh / height.toDouble())
        val shape = width / height.toDouble()
        val highest = (height * scale / STEP).toInt().coerceAtLeast(1)
        return (highest downTo (highest * .84).toInt().coerceAtLeast(1)).map { it * STEP }.map { high ->
            val wide = (high * shape / WIDE).roundToInt().coerceIn(1, mostWide / WIDE) * WIDE
            wide to high
        }.minBy { (wide, high) -> abs(wide / high.toDouble() / shape - 1) * 12 + (1 - high / (height * scale)) }
    }

    private const val STEP = 16
    private const val WIDE = 32
}
