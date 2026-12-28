package sh.contrail.sky

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * The noise every cloud is made from, as `noise.js` of the receiver for Linux makes it: the same on every start, so
 * that a sky can be painted twice.
 */
internal object Noise {
    private const val F = 256
    const val SHAPE_WIDTH = 1024
    const val SHAPE_HEIGHT = 512

    /** 256 by 256 random numbers. Their green is their red moved by (37, 17), which lets the shader read noise in three directions with a single look. */
    val random: ByteArray by lazy {
        val out = ByteArray(F * F * 4)
        var seed = 20261224
        for (i in out.indices) {
            seed = seed * 1664525 + 1013904223
            out[i] = (seed ushr 24).toByte()
        }
        for (y in 0 until F) for (x in 0 until F) out[(y * F + x) * 4 + 1] = out[((y + 17 and 255) * F + (x + 37 and 255)) * 4]
        out
    }

    /**
     * The shapes of the clouds, in one picture that is read pixel by pixel: where the low heap clouds stand, what
     * frays their edges, and the round cloudlets of the middle deck. Each pixel carries its neighbours with it (red
     * itself, green the one to its right, blue the one below, alpha both), and the shader does the smoothing.
     */
    val shapes: ByteArray by lazy { Shapes().make() }

    /** How much of the sky lies under heaps when they grow only where their field is at least this strong (0 to 255). */
    private val levels = DoubleArray(256)

    /** The strength (0 to 1) the field of the heaps needs so that this [share] of the sky lies under them. */
    fun strengthFor(share: Double): Double {
        shapes
        var v = 255
        while (v > 0 && levels[v] < share) v--
        return v / 255.0
    }

    /** Noise at one size: how many cells across, its weight, and how much of it is folded over into round bumps. */
    private class Size(val cells: Int, val weight: Double, val fold: Double)

    private val HEAPS = listOf(Size(3, 0.5, 0.0), Size(7, 1.0, 0.0), Size(13, 0.62, 0.3))
    private val EDGES = listOf(Size(4, 1.0, 0.6), Size(8, 0.6, 0.7), Size(16, 0.36, 0.7), Size(32, 0.2, 0.7), Size(64, 0.1, 0.7))

    /** So many cloudlets across the field, what gathers them into clumps, and the lumps on a cloudlet. */
    private const val FLOCK = 22
    private val CLUMPS = listOf(Size(3, 0.5, 0.0), Size(7, 0.5, 0.0))
    private val LUMPY = listOf(Size(19, 0.08, 0.6), Size(41, 0.055, 0.6))

    private class Shapes {
        private val out = ByteArray(SHAPE_WIDTH * SHAPE_HEIGHT * 4)
        private val level = IntArray(F * F)
        private var state = 77001

        private fun roll(): Double {
            state = state * 1664525 + 1013904223
            return (state ushr 8) / 16777216.0
        }

        fun make(): ByteArray {
            val counts = keep(noise(HEAPS), 0)
            var above = 0
            for (v in 255 downTo 0) {
                above += counts[v]
                levels[v] = above / (F * F).toDouble()
            }
            keep(noise(EDGES), F)
            val flock = noise(LUMPY)
            val clumps = noise(CLUMPS)
            val cells = FloatArray(FLOCK * FLOCK * 7)
            for (i in 0 until FLOCK * FLOCK) {
                val x = 0.5 + (roll() - 0.5) * 0.8
                val y = 0.5 + (roll() - 0.5) * 0.8
                val row = floor((i / FLOCK + y) * F / FLOCK).toInt() % F
                val here = clumps[row * F + floor((i % FLOCK + x) * F / FLOCK).toInt() % F]
                val high = clamp(0.8 + here * 1.6) * (0.5 + 0.5 * roll())
                val wide = 0.34 + 0.36 * high
                val long = 1 + 0.6 * roll()
                val turn = roll() * PI
                val at = i * 7
                cells[at] = x.toFloat()
                cells[at + 1] = y.toFloat()
                cells[at + 2] = high.toFloat()
                cells[at + 3] = (cos(turn) / (wide * long)).toFloat()
                cells[at + 4] = (sin(turn) / (wide * long)).toFloat()
                cells[at + 5] = (-sin(turn) / wide).toFloat()
                cells[at + 6] = (cos(turn) / wide).toFloat()
            }
            for (y in 0 until F) flockRow(flock, y, cells)
            keep(flock, 2 * F)
            return out
        }

        private fun noise(sizes: List<Size>): FloatArray {
            val field = FloatArray(F * F)
            for (size in sizes) {
                val n = size.cells
                val gx = FloatArray(n * n)
                val gy = FloatArray(n * n)
                for (i in gx.indices) {
                    val turn = roll() * PI * 2
                    gx[i] = cos(turn).toFloat()
                    gy[i] = sin(turn).toFloat()
                }
                for (y in 0 until F) slopesRow(field, y, size, gx, gy)
            }
            return field
        }

        /** Adds one row of noise made of slopes, which shows no grid. */
        private fun slopesRow(field: FloatArray, y: Int, size: Size, gx: FloatArray, gy: FloatArray) {
            val n = size.cells
            val step = n / F.toDouble()
            val v = y * step
            val j = floor(v).toInt()
            val fv = v - j
            val sv = fv * fv * fv * (fv * (fv * 6 - 15) + 10)
            val r0 = j * n
            val r1 = (j + 1) % n * n
            for (x in 0 until F) {
                val u = x * step
                val i = floor(u).toInt()
                val fu = u - i
                val su = fu * fu * fu * (fu * (fu * 6 - 15) + 10)
                val i1 = (i + 1) % n
                val a = gx[r0 + i] * fu + gy[r0 + i] * fv
                val b = gx[r0 + i1] * (fu - 1) + gy[r0 + i1] * fv
                val c = gx[r1 + i] * fu + gy[r1 + i] * (fv - 1)
                val d = gx[r1 + i1] * (fu - 1) + gy[r1 + i1] * (fv - 1)
                val wave = (a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv).toFloat() * 2.4
                val at = y * F + x
                field[at] = (field[at] + size.weight * (wave + size.fold * (abs(wave) * 1.7 - 0.5 - wave))).toFloat()
            }
        }

        /**
         * Adds one row of the flock. A cloudlet is a dome, widest where it is highest, a little longer one way than
         * the other. Where two meet, the higher one counts, which leaves a crease between them.
         */
        private fun flockRow(field: FloatArray, y: Int, cells: FloatArray) {
            val wide = F / FLOCK.toDouble()
            val v = y / wide
            val j = floor(v).toInt()
            for (x in 0 until F) {
                val u = x / wide
                val k = floor(u).toInt()
                var top = 0.0
                for (cj in j - 1..j + 1) for (ci in k - 1..k + 1) {
                    val at = (cj.mod(FLOCK) * FLOCK + ci.mod(FLOCK)) * 7
                    val dx = ci + cells[at].toDouble() - u
                    val dy = cj + cells[at + 1].toDouble() - v
                    val a = cells[at + 3] * dx + cells[at + 4] * dy
                    val b = cells[at + 5] * dx + cells[at + 6] * dy
                    val dome = cells[at + 2] * (1 - a * a - b * b)
                    if (dome > top) top = dome
                }
                field[y * F + x] = (field[y * F + x] + top).toFloat()
            }
        }

        /** Keeps a field as eight bits between its least and its most, and says how many of its pixels have each. */
        private fun keep(field: FloatArray, left: Int): IntArray {
            val least = field.min().toDouble()
            val most = field.max().toDouble()
            val counts = IntArray(256)
            for (i in field.indices) {
                level[i] = (255.0 * (field[i] - least) / (most - least)).roundToInt()
                counts[level[i]]++
            }
            for (y in 0 until F) {
                val down = (y + 1) % F * F
                for (x in 0 until F) {
                    val at = (y * SHAPE_WIDTH + left + x) * 4
                    val right = (x + 1) % F
                    out[at] = level[y * F + x].toByte()
                    out[at + 1] = level[y * F + right].toByte()
                    out[at + 2] = level[down + x].toByte()
                    out[at + 3] = level[down + right].toByte()
                }
            }
            return counts
        }
    }
}
