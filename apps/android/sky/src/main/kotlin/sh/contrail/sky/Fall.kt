package sh.contrail.sky

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** What the display's shader needs to let rain or snow fall in front of the sky. */
internal class Fall(val kind: Falling, val lean: Double, val sheets: FloatArray)

internal class Tile(val width: Int, val height: Int, val pixels: ByteArray)

/**
 * Rain, drizzle and snow in front of the sky: one tile of streaks or flakes, drawn once, which the display's shader
 * lays over the picture twice, at two sizes and two speeds, so that some of it is near and some far. With restraint:
 * this is a living room. The numbers are those of `fall.js` of the receiver for Linux.
 */
internal enum class Falling(
    /** How wide and tall a tile is, in pixels of a display 720 high, and in pixels of its own. */
    private val wide: Int, private val tall: Int, private val width: Int, private val height: Int,
    /** For each sheet: how large the tile is drawn, how fast it falls in pixels a second on a display 720 high, how strongly it shows. */
    private val sheets: List<DoubleArray>,
    /** How many of a sort, their least length or radius and how much more it may be, the least strength and how much more, the least width and how much more. */
    private val sorts: List<DoubleArray>,
    val ink: FloatArray,
) {
    NOTHING(1, 1, 1, 1, emptyList(), emptyList(), floatArrayOf(1f, 1f, 1f)),
    RAIN(
        384, 640, 256, 512,
        listOf(doubleArrayOf(0.7, 400.0, 0.6), doubleArrayOf(1.15, 620.0, 0.8)),
        // Most of the rain is far, fine and faint. A few drops pass close by.
        listOf(
            doubleArrayOf(64.0, 26.0, 34.0, 0.07, 0.11, 0.7, 0.3),
            doubleArrayOf(26.0, 50.0, 60.0, 0.14, 0.2, 0.9, 0.5),
            doubleArrayOf(5.0, 110.0, 80.0, 0.24, 0.2, 1.4, 0.6),
        ),
        floatArrayOf(222 / 255f, 234 / 255f, 1f),
    ),
    DRIZZLE(
        384, 384, 256, 256,
        listOf(doubleArrayOf(0.6, 210.0, 0.55), doubleArrayOf(0.95, 300.0, 0.7)),
        listOf(doubleArrayOf(70.0, 10.0, 14.0, 0.14, 0.16, 0.7, 0.2), doubleArrayOf(20.0, 18.0, 18.0, 0.2, 0.18, 0.8, 0.3)),
        floatArrayOf(222 / 255f, 234 / 255f, 1f),
    ),
    SNOW(
        512, 512, 512, 512,
        listOf(doubleArrayOf(0.9, 30.0, 0.72), doubleArrayOf(2.4, 66.0, 0.62)),
        listOf(doubleArrayOf(50.0, 1.7, 1.2, 0.32, 0.3), doubleArrayOf(18.0, 2.8, 1.8, 0.28, 0.24)),
        floatArrayOf(1f, 1f, 1f),
    ),
    ;

    /** [lean] is how far the wind tips it over, in radians, and [h] how high the display is, in pixels. */
    fun at(amount: Double, lean: Double, moving: Boolean, t: Double, h: Int): Fall? {
        if (this == NOTHING) return null
        val unit = h / 720.0
        // It sets in and lets up, and is never there at a stroke.
        val full = when (this) {
            RAIN -> 0.35 + amount * 0.65
            DRIZZLE -> 0.45 + amount
            else -> 0.4 + amount * 0.6
        }
        val strength = min(1.0, amount / 0.18) * min(1.0, full * if (moving) 1.0 else 0.8)
        val out = FloatArray(8)
        sheets.forEachIndexed { i, (size, speed, strong) ->
            val height = tall * size * unit
            // The tile's first row is its top, and the picture is counted from the bottom: hence the two minus signs. Snow
            // is counted backwards across as well, which is how the shader knows it from rain: it wanders as it falls.
            out[i * 4] = ((if (this == SNOW) -1 else 1) / (wide * size * unit)).toFloat()
            out[i * 4 + 1] = (-1 / height).toFloat()
            out[i * 4 + 2] = if (moving) (-(t * speed * unit / height % 1)).toFloat() else 0f
            // A still sky has one sheet of rain, or it would look like scratches.
            out[i * 4 + 3] = if (i == 1 && !moving && this != SNOW) 0f else (strong * strength).toFloat()
        }
        return Fall(this, if (this == SNOW) lean * 0.6 else lean, out)
    }

    /** White on black, its sides powers of two, without a seam where two tiles meet. */
    fun tile(): Tile {
        val light = DoubleArray(width * height)
        val across = width / wide.toDouble()
        val down = height / tall.toDouble()
        var seed = if (this == SNOW) 23 else 11
        fun roll(): Double {
            seed = seed * 1664525 + 1013904223
            return (seed ushr 8) / 16777216.0
        }

        fun add(x: Int, y: Int, v: Double) {
            light[y.mod(height) * width + x.mod(width)] += v
        }

        /** A soft dot, a little taller than it is wide. */
        fun dot(cx: Double, cy: Double, r: Double, strong: Double) {
            val rx = r * 1.7 * across
            val ry = r * 1.7 * 1.4 * down
            for (y in (cy * down - ry).toInt() - 1..(cy * down + ry).toInt() + 1) for (x in (cx * across - rx).toInt() - 1..(cx * across + rx).toInt() + 1) {
                val dx = (x + 0.5 - cx * across) / rx
                val dy = (y + 0.5 - cy * down) / ry
                val far = sqrt(dx * dx + dy * dy)
                if (far < 1) add(x, y, strong * if (far < 0.4) mix(0.6, 0.42, far / 0.4) else mix(0.42, 0.0, (far - 0.4) / 0.6))
            }
        }

        /** An upright streak that is brightest near its lower end. */
        fun streak(px: Double, py: Double, length: Double, broad: Double, strong: Double) {
            val left = (px - broad / 2) * across
            val right = (px + broad / 2) * across
            for (y in (py * down).toInt()..((py + length) * down).toInt()) {
                val along = ((y + 0.5) / down - py) / length
                if (along !in 0.0..1.0) continue
                val v = strong * if (along < 0.8) along / 0.8 else (1 - along) / 0.2
                for (x in left.toInt()..right.toInt()) add(x, y, v * max(0.0, min(right, x + 1.0) - max(left, x.toDouble())))
            }
        }

        for (sort in sorts) repeat(sort[0].toInt()) {
            val px = roll() * wide
            val py = roll() * tall
            val size = sort[1] + roll() * sort[2]
            val strong = sort[3] + roll() * sort[4]
            if (this == SNOW) {
                // A flake is not a ball: two or three soft dots that run into one. A point of light would be a star.
                dot(px, py, size, strong)
                dot(px + (roll() - 0.5) * size, py + (roll() - 0.5) * size, size * 0.7, strong)
                dot(px + (roll() - 0.5) * size * 1.4, py + (roll() - 0.5) * size * 1.4, size * 0.55, strong)
            } else {
                streak(px, py, size, sort[5] + roll() * sort[6], strong)
            }
        }
        val pixels = ByteArray(width * height * 4)
        for (i in light.indices) {
            val v = (min(1.0, abs(light[i])) * 255).roundToInt().toByte()
            for (k in 0 until 3) pixels[i * 4 + k] = v
            pixels[i * 4 + 3] = -1
        }
        return Tile(width, height, pixels)
    }
}
