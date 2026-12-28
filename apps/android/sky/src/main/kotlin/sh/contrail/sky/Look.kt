package sh.contrail.sky

import kotlin.math.max
import kotlin.math.min

/** What the picture is like, for whoever puts words in front of it. Lightness goes from 0 to 1, colours are red, green and blue from 0 to 1. */
class Look internal constructor(
    /** How light the lower third is. */
    val light: Double,
    val ground: DoubleArray,
    /** The colour at the top of the picture. */
    val top: DoubleArray,
    /** The height of the sun in degrees, below nought when it is down. */
    val sunHeight: Double,
    /** The sky where the name of the display stands, and where the time does. */
    val name: Place,
    val time: Place,
) {
    class Place(val min: Double, val max: Double, val mean: Double)

    companion object {
        internal fun luma(r: Double, g: Double, b: Double) = 0.2126 * r + 0.7152 * g + 0.0722 * b

        internal fun luma(c: DoubleArray) = luma(c[0], c[1], c[2])

        /** Before anything is painted: worked out from the colours of the hour. */
        internal fun guess(sky: Sky, colours: Colours): Look {
            val low = (0..2).map { luma(colours.sky[it]) }
            val cloud = if (sky.cover > 0.05 && colours.closed < 0.5) luma(colours.lowLit) else 0.0
            val near = smooth(22.0, 8.0, kotlin.math.abs(sky.sunHeight - 6)) * smooth(-1.2, 2.5, sky.sunHeight) * (1 - colours.closed)
            val least = low.min() * 0.92
            val most = min(1.0, max(low.max(), max(cloud, luma(colours.glow) * colours.glowAmount)) + 0.35 * near)
            val top = luma(colours.sky[4])
            val high = min(1.0, top + if (cloud > 0) 0.3 * (cloud - top) else 0.0)
            val ground = DoubleArray(3) { colours.sky[0][it] * 0.3 + colours.sky[1][it] * 0.45 + colours.sky[2][it] * 0.25 }
            return Look(luma(ground), ground, colours.sky[4], sky.sunHeight, Place(top, high, (top + high) / 2), Place(least, most, (least + most) / 2))
        }
    }
}
