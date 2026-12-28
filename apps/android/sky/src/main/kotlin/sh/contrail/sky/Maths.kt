package sh.contrail.sky

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

internal const val RAD = PI / 180

internal fun clamp(v: Double, lo: Double = 0.0, hi: Double = 1.0) = min(hi, max(lo, v))

internal fun mix(a: Double, b: Double, t: Double) = a + (b - a) * t

internal fun smooth(a: Double, b: Double, v: Double): Double {
    val t = clamp((v - a) / (b - a))
    return t * t * (3 - 2 * t)
}

/** An angle between -180 and 180. */
internal fun half(a: Double) = (a + 180).mod(360.0) - 180

internal fun sinD(a: Double) = sin(a * RAD)

internal fun cosD(a: Double) = cos(a * RAD)

/** Random numbers that are the same for the same seed, and the same as those of the sky in the receiver for Linux. */
internal class Dice(private var seed: Int) {
    fun roll(): Double {
        seed += 0x6d2b79f5
        var t = seed
        t = (t xor (t ushr 15)) * (t or 1)
        t = t xor (t + (t xor (t ushr 7)) * (t or 61))
        return (t xor (t ushr 14)).toUInt().toDouble() / 4294967296.0
    }
}
