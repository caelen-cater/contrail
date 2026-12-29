package sh.contrail.sky

import kotlin.math.max
import kotlin.math.min

/**
 * What a picture is like, for whoever puts words in front of it. Lightness goes from 0 to 1, and colours are red, green
 * and blue from 0 to 1.
 */
data class Look(
    /** How light the lower third is. */
    val light: Double,
    val ground: Tone,
    /** The colour at the top of the picture. */
    val top: Tone,
    /** The sky where the name of the display stands, where the time does, and where the card does. */
    val name: Place,
    val left: Place,
    val right: Place,
    /** The height of the sun in degrees, below nought when it is down. */
    val sunHeight: Double,
) {
    data class Place(val min: Double, val max: Double, val mean: Double)

    data class Tone(val red: Double, val green: Double, val blue: Double) {
        val luma get() = luma(red, green, blue)

        /** Towards another colour. */
        fun to(other: Tone, t: Double) = Tone(mix(red, other.red, t), mix(green, other.green, t), mix(blue, other.blue, t))
    }

    companion object {
        private fun luma(red: Double, green: Double, blue: Double) = 0.2126 * red + 0.7152 * green + 0.0722 * blue

        /** Shares of the picture, from the left and from the top. */
        private class Corner(val x0: Double, val x1: Double, val y0: Double, val y1: Double) {
            var min = 1.0
            var max = 0.0
            var sum = 0.0
            var count = 0

            fun place() = if (count == 0) Place(0.0, 0.0, 0.0) else Place(min, max, sum / count)
        }

        /** Reads a tiny copy of a picture, about 64 pixels wide, as red, green and blue in the lower 24 bits, from the top left. */
        fun of(pixels: IntArray, width: Int, height: Int, sunHeight: Double): Look {
            val name = Corner(.03, .2, .02, .12)
            val left = Corner(.0, .36, .77, .93)
            val right = Corner(.66, 1.0, .5, .95)
            val ground = DoubleArray(4)
            val top = DoubleArray(4)
            for (row in 0 until height) for (column in 0 until width) {
                val pixel = pixels[row * width + column]
                val rgb = doubleArrayOf((pixel shr 16 and 255) / 255.0, (pixel shr 8 and 255) / 255.0, (pixel and 255) / 255.0, 1.0)
                val x = (column + .5) / width
                val y = (row + .5) / height
                if (y > 2 / 3.0) for (i in 0..3) ground[i] += rgb[i]
                if (y < .08) for (i in 0..3) top[i] += rgb[i]
                val l = luma(rgb[0], rgb[1], rgb[2])
                for (corner in listOf(name, left, right)) {
                    if (x < corner.x0 || x > corner.x1 || y < corner.y0 || y > corner.y1) continue
                    corner.min = min(corner.min, l)
                    corner.max = max(corner.max, l)
                    corner.sum += l
                    corner.count++
                }
            }
            fun mean(sum: DoubleArray) = Tone(sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3])
            val low = mean(ground)
            return Look(low.luma, low, mean(top), name.place(), left.place(), right.place(), sunHeight)
        }

        /** What it is like before there is a picture, by how high the sun stands. */
        fun guess(sunHeight: Double): Look {
            val day = clamp((sunHeight + 8) / 16)
            val low = Tone(.03 + .6 * day, .05 + .66 * day, .1 + .68 * day)
            val top = Tone(.02 + .18 * day, .03 + .34 * day, .08 + .52 * day)
            val foot = Place(low.luma * .8, min(1.0, low.luma * 1.15), low.luma)
            return Look(low.luma, low, top, Place(top.luma * .8, top.luma * 1.2, top.luma), foot, foot, sunHeight)
        }
    }
}

internal fun clamp(v: Double, lo: Double = 0.0, hi: Double = 1.0) = min(hi, max(lo, v))

internal fun mix(a: Double, b: Double, t: Double) = a + (b - a) * t

internal fun smooth(a: Double, b: Double, v: Double): Double {
    val t = clamp((v - a) / (b - a))
    return t * t * (3 - 2 * t)
}
