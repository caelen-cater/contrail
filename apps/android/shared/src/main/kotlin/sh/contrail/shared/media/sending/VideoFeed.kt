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
     * pixels, and a size that is a little smaller but has the right shape shows no black edge.
     */
    fun fit(width: Int, height: Int, mostWide: Int, mostHigh: Int): Pair<Int, Int> {
        val scale = minOf(1.0, mostWide / width.toDouble(), mostHigh / height.toDouble())
        val shape = width / height.toDouble()
        val highest = (height * scale / STEP).toInt().coerceAtLeast(1)
        return (highest downTo (highest * .84).toInt().coerceAtLeast(1)).map { it * STEP }.map { high ->
            val wide = (high * shape / STEP).roundToInt().coerceIn(1, mostWide / STEP) * STEP
            wide to high
        }.minBy { (wide, high) -> abs(wide / high.toDouble() / shape - 1) * 12 + (1 - high / (height * scale)) }
    }

    /** A part of a picture. */
    data class Part(val x: Int, val y: Int, val width: Int, val height: Int)

    /**
     * Where a screen of this size is on a square one that shows all of it, as Android puts it there: in the middle, and
     * as large as it fits. One line is left out on either side that has black next to it, which would shine through.
     */
    fun inSquare(width: Int, height: Int, side: Int): Part = when {
        width > height -> (side * height / width).let { Part(0, (side - it) / 2 + 1, side, it - 2) }
        height > width -> (side * width / height).let { Part((side - it) / 2 + 1, 0, it - 2, side) }
        else -> Part(0, 0, side, side)
    }

    private const val STEP = 16
}
