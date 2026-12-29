package sh.contrail.shared.display

import android.os.SystemClock
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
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

        /** The ink for a sky that nobody has worn any for yet. */
        fun on(look: Look): Ink = Inks().on(look, moves = false)
    }
}

/** Chooses the ink for one screen, and changes it only for a reason: a cloud that drifts by must not flip it. */
class Inks(private val clock: () -> Long = SystemClock::elapsedRealtime) {
    private var last: Ink? = null

    /** A day so dark that it wears the night's ink, and since when it has asked for the other one. */
    private var storm = false
    private var dims: Long? = null

    /** The same for the corner with the name. */
    private var turns: Long? = null

    /** [moves] is whether the sky changes by itself. In a picture that stands still nothing drifts by. */
    fun on(look: Look, moves: Boolean): Ink {
        val dark = dark(look, moves)
        val (shade, by) = help(look, dark)
        val deep = deep(look, moves)
        val top = look.name
        val cloudy = top.max - top.min
        val nameBy = clamp(if (deep) 1 - .44 / max(top.max, .01) else (.56 - top.min) * 1.6, 0.0, if (deep) .7 else .55)
        return Ink(
            dark = dark,
            deep = deep,
            shade = colour(shade, step(by, .04)),
            nameShade = colour(look.top.to(if (deep) NIGHT else WHITE, .45), step(nameBy, .05)),
            halo = if (dark) Color(4, 12, 28).copy(alpha = .36f) else Color.White.copy(alpha = .5f),
            nameHalo = (if (deep) Color(4, 12, 28) else Color.White).copy(alpha = step(clamp((if (deep) .36 else .5) + cloudy * .5, 0.0, .8), .05).toFloat()),
            paper = colour(MOONLIT.to(WHITE, smooth(.2, .7, look.light)), 1.0),
        ).also { last = it }
    }

    /** It turns at a fixed height of the sun, which passes any height twice a day, where a brightness can hover around a threshold all evening. */
    private fun dark(look: Look, moves: Boolean): Boolean {
        val before = last?.dark
        if (look.sunHeight < DUSK + if (before == null) 0.0 else if (before) .3 else -.3) {
            storm = false
            dims = null
            return true
        }
        // A day can be dark as well: under a storm, or above the clouds, where a gap shows the sea. The time then wears the ink
        // that needs less help. Under a dark sky light words look right even where the sun breaks through behind them.
        val gain = help(look, false).second - help(look, true).second + clamp(1.5 * (.56 - look.light), 0.0, .3)
        val wants = gain > if (storm) -.12 else .12
        if (wants == storm) {
            dims = null
        } else if (before == null || !moves || clock() - (dims ?: clock().also { dims = it }) > if (abs(gain) > .3) HOLD / 5 else HOLD) {
            storm = wants
            dims = null
        }
        return storm
    }

    /** In a sky of a middle tone, streaks of thin cloud on blue, light letters on a deeper shade are the ones that are read. */
    private fun deep(look: Look, moves: Boolean): Boolean {
        val before = last?.deep
        val top = look.name.mean
        val wants = top < .6 + if (before == null) 0.0 else if (before) .02 else -.02
        if (wants == before) {
            turns = null
            return wants
        }
        if (before != null && moves && abs(top - .6) <= .12 && clock() - (turns ?: clock().also { turns = it }) <= HOLD) return before
        turns = null
        return wants
    }

    /**
     * What the sky behind the time needs for an ink to stand on it: the shade that is laid there, and by how much. Where it
     * is uneven it is calmed by as much as it is uneven, and where it is neither dark nor bright it is helped by as much as
     * the ink needs. The tiny copy that this is read from has smoothed the worst away, so its ends are taken a quarter further out.
     */
    private fun help(look: Look, light: Boolean): Pair<Look.Tone, Double> {
        val foot = look.left
        val uneven = foot.max - foot.min
        // Light ink stands at 6 to 1 on anything under 0.37. The shade is a deeper tone of the sky it lies on: near black, it looks like soot on a sunset.
        if (light) return look.ground.to(NIGHT, .7) to clamp(max((uneven - .1) * 1.2, 1 - .37 / max(foot.max + uneven / 4, .01)), 0.0, .6)
        // Dark ink wants the sky over 0.56. The mist is of the sky's own colour, which does not turn milky.
        val shade = look.ground.to(WHITE, .72)
        val worst = max(0.0, foot.min - uneven / 4)
        return shade to clamp(max((uneven - .1) * 1.2, (.56 - worst) / max(shade.luma - worst, .01)), 0.0, .7)
    }

    private companion object {
        /** The sun's height under which the time and the card wear light ink: the middle of civil twilight. */
        const val DUSK = -2.5

        /** Milliseconds that a sky has to ask for the other ink before it gets it. */
        const val HOLD = 55_000L
        val NIGHT = Look.Tone(4 / 255.0, 10 / 255.0, 22 / 255.0)
        val WHITE = Look.Tone(1.0, 1.0, 1.0)
        val MOONLIT = Look.Tone(198 / 255.0, 207 / 255.0, 221 / 255.0)

        fun clamp(v: Double, low: Double, high: Double) = min(high, max(low, v))

        fun smooth(low: Double, high: Double, v: Double): Double {
            val t = clamp((v - low) / (high - low), 0.0, 1.0)
            return t * t * (3 - 2 * t)
        }

        /** In steps: a sky that changes a little with every picture must not draw the words again each time. */
        fun step(v: Double, size: Double) = round(v / size) * size

        fun colour(c: Look.Tone, alpha: Double) = Color(step(c.red, .02).toFloat().coerceIn(0f, 1f), step(c.green, .02).toFloat().coerceIn(0f, 1f), step(c.blue, .02).toFloat().coerceIn(0f, 1f), alpha.toFloat())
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
