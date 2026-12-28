package sh.contrail.shared.display

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.round
import sh.contrail.sky.Look

/**
 * What the words in front of the sky wear, so that they can be read on the piece of sky behind them and never look
 * like a sticker on it. These are the rules of `face.js` of the receiver for Linux.
 */
@Immutable
data class Ink(
    /** Light ink for the time and light words on smoked glass for the card: from dusk on, and under a sky as dark as that. */
    val dark: Boolean,
    /** The same for the name, which stands where the sky is deeper. */
    val deep: Boolean,
    /** Behind the time and behind the name: a soft shade of the sky's own making, only as strong as the sky there asks. */
    val shade: Color,
    val nameShade: Color,
    /** Around their letters. */
    val halo: Color,
    val nameHalo: Color,
    /** What the QR code stands on: paper by day, and the same paper by moonlight. */
    val paper: Color,
) {
    val time get() = if (dark) LIGHT else DARK
    val name get() = if (deep) LIGHT else DARK

    companion object {
        val DARK = Color(12, 24, 38)
        val LIGHT = Color(244, 248, 251)

        /** The sun's height under which the time and the card wear light ink: the middle of civil twilight. */
        private const val DUSK = -2.5
        private val NIGHT = doubleArrayOf(4 / 255.0, 10 / 255.0, 22 / 255.0)
        private val WHITE = doubleArrayOf(1.0, 1.0, 1.0)
        private val MOONLIT = doubleArrayOf(198 / 255.0, 207 / 255.0, 221 / 255.0)

        /** The ink for a sky. [last] is what is worn now, and is changed only for a reason: a sky can hover around a threshold all evening. */
        fun on(look: Look, last: Ink?): Ink {
            val night = look.sunHeight < DUSK + (if (last == null) 0.0 else if (last.dark) .3 else -.3)
            // A storm at noon can be darker than dusk. Under about half, white digits need less help than dark ones.
            val storm = !night && look.light < if (last?.dark == true) .56 else .5
            val dark = night || storm
            val foot = look.time
            val uneven = foot.max - foot.min
            val shade: DoubleArray
            val by: Double
            if (dark) {
                // The shade is a deeper tone of the sky it lies on: near black, it looks like soot on a sunset.
                by = clamp(max((uneven - .1) * 1.2, 1 - .42 / max(foot.max + uneven / 4, .01)), 0.0, .6)
                shade = mix(look.ground, NIGHT, .7)
            } else {
                shade = mix(look.ground, WHITE, .72)
                val worst = max(0.0, foot.min - uneven / 4)
                by = clamp(max((uneven - .1) * 1.2, (.56 - worst) / max(luma(shade) - worst, .01)), 0.0, .7)
            }
            val top = look.name
            val clear = abs(top.mean - .5) > .12
            val deep = if (last == null || clear) top.mean < .5 else top.mean < if (last.deep) .52 else .48
            val cloudy = top.max - top.min
            val nameBy = clamp(if (deep) 1 - .5 / max(top.max, .01) else (.56 - top.min) * 1.6, 0.0, .55)
            return Ink(
                dark = dark,
                deep = deep,
                shade = colour(shade, step(by, .04)),
                nameShade = colour(mix(look.top, if (deep) NIGHT else WHITE, .45), step(nameBy, .05)),
                halo = if (dark) Color(4, 12, 28).copy(alpha = .36f) else Color.White.copy(alpha = .5f),
                nameHalo = (if (deep) Color(4, 12, 28) else Color.White).copy(alpha = step(clamp((if (deep) .36 else .5) + cloudy * .4, 0.0, .7), .05).toFloat()),
                paper = colour(mix(MOONLIT, WHITE, smooth(.2, .7, look.light)), 1.0),
            )
        }

        private fun mix(a: DoubleArray, b: DoubleArray, t: Double) = DoubleArray(3) { a[it] + (b[it] - a[it]) * t }

        private fun luma(c: DoubleArray) = .2126 * c[0] + .7152 * c[1] + .0722 * c[2]

        private fun clamp(v: Double, low: Double, high: Double) = v.coerceIn(low, high)

        private fun smooth(low: Double, high: Double, v: Double): Double {
            val t = clamp((v - low) / (high - low), 0.0, 1.0)
            return t * t * (3 - 2 * t)
        }

        /** In steps: a sky that changes a little with every picture must not draw the words again each time. */
        private fun step(v: Double, size: Double) = round(v / size) * size

        private fun colour(c: DoubleArray, alpha: Double) = Color(step(c[0], .02).toFloat().coerceIn(0f, 1f), step(c[1], .02).toFloat().coerceIn(0f, 1f), step(c[2], .02).toFloat().coerceIn(0f, 1f), alpha.toFloat())
    }
}

/** Smoked glass, for whatever stands over a cast: its tint is opaque, because a blur would have to be worked out again for every picture. */
object Glass {
    val tint = Color(14, 22, 34)
    val ink = Ink.LIGHT
    val soft = Ink.LIGHT.copy(alpha = .72f)
    val hair = Ink.LIGHT.copy(alpha = .14f)
    val plate = Color(226, 234, 241)
}
