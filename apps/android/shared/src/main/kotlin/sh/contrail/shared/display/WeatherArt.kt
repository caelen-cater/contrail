package sh.contrail.shared.display

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The weather in a word or two and one small drawing. The drawings are lines of one weight with round ends, on a grid
 * of 24, in the colour of the type beside them, as `weather.js` of the receiver for Linux draws them.
 */
class WeatherKind private constructor(private val art: Art, private val day: String, private val night: String = day) {
    fun words(sunUp: Boolean) = if (sunUp) day else night

    @Composable
    fun Drawing(sunUp: Boolean, colour: Color, modifier: Modifier = Modifier) {
        val steps = remember(this, sunUp) { art.draw(sunUp) }
        Canvas(
            modifier
                .semantics { contentDescription = words(sunUp) }
                // What is behind a cloud is cut away around it, and that must not cut into the sky as well.
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen },
        ) {
            scale(size.width / 24, size.height / 24, Offset.Zero) { for (step in steps) step(this, colour) }
        }
    }

    private enum class Art(val draw: (Boolean) -> List<Step>) {
        CLEAR({ day -> listOf(line(if (day) sun(12.0, 12.0, 4.2, 7.4, 9.8) else moon(11.4, 12.4, 7.6))) }),
        FEW({ day -> before(if (day) sun(10.2, 10.2, 4.0, 7.0, 9.1, setOf(0, 1, 2)) else moon(10.0, 10.4, 6.8, -.6), 9.4, 8.2, .6) }),
        PARTLY({ day -> lit(day, false) }),
        OVERCAST({ _ -> before(cloud(7.6, -1.4, .62), 0.0, 2.2, .92) }),
        FOG({ _ -> listOf(raised(), line("M5.2 18.4h13.6M8 22h8")) }),
        DRIZZLE({ _ -> listOf(raised(), dots(8.6 to 18.6, 12.2 to 18.6, 15.8 to 18.6, 10.2 to 21.8, 13.8 to 21.8)) }),
        RAIN({ _ -> listOf(raised(), fall(18.2, 3.6, 8.9, 12.7, 16.5)) }),
        DOWNPOUR({ _ -> listOf(raised(), fall(17.9, 4.6, 7.6, 10.9, 14.2, 17.5)) }),
        SLEET({ _ -> listOf(raised(), fall(18.2, 3.6, 8.4, 17.6), flakes(12.4 to 20.4)) }),
        SNOW({ _ -> listOf(raised(), flakes(8.7 to 20.4, 15.6 to 20.4)) }),
        SHOWERS({ day -> lit(day, true) + fall(18.2, 3.6, 10.4, 14.2, 18.0) }),
        FLURRIES({ day -> lit(day, true) + flakes(10.6 to 20.6, 17.2 to 20.6) }),
        THUNDER({ _ -> listOf(raised(), bolt(0.0)) }),
        HAIL({ _ -> listOf(raised(), bolt(-2.4), dots(16.0 to 18.8, 14.6 to 22.0)) }),
    }

    companion object {
        private val KINDS = mapOf(
            0 to WeatherKind(Art.CLEAR, "Sunny", "Clear"),
            1 to WeatherKind(Art.FEW, "Mostly sunny", "Mostly clear"),
            2 to WeatherKind(Art.PARTLY, "Partly cloudy"),
            3 to WeatherKind(Art.OVERCAST, "Overcast"),
            45 to WeatherKind(Art.FOG, "Fog"),
            48 to WeatherKind(Art.FOG, "Freezing fog"),
            51 to WeatherKind(Art.DRIZZLE, "Light drizzle"),
            53 to WeatherKind(Art.DRIZZLE, "Drizzle"),
            55 to WeatherKind(Art.DRIZZLE, "Heavy drizzle"),
            56 to WeatherKind(Art.SLEET, "Freezing drizzle"),
            57 to WeatherKind(Art.SLEET, "Freezing drizzle"),
            61 to WeatherKind(Art.RAIN, "Light rain"),
            63 to WeatherKind(Art.RAIN, "Rain"),
            65 to WeatherKind(Art.DOWNPOUR, "Heavy rain"),
            66 to WeatherKind(Art.SLEET, "Freezing rain"),
            67 to WeatherKind(Art.SLEET, "Freezing rain"),
            71 to WeatherKind(Art.SNOW, "Light snow"),
            73 to WeatherKind(Art.SNOW, "Snow"),
            75 to WeatherKind(Art.SNOW, "Heavy snow"),
            77 to WeatherKind(Art.SNOW, "Snow grains"),
            80 to WeatherKind(Art.SHOWERS, "Light showers"),
            81 to WeatherKind(Art.SHOWERS, "Showers"),
            82 to WeatherKind(Art.SHOWERS, "Heavy showers"),
            85 to WeatherKind(Art.FLURRIES, "Snow showers"),
            86 to WeatherKind(Art.FLURRIES, "Heavy snow showers"),
            95 to WeatherKind(Art.THUNDER, "Thunderstorm"),
            96 to WeatherKind(Art.HAIL, "Thunder and hail"),
            99 to WeatherKind(Art.HAIL, "Thunder and hail"),
        )

        /** What to say and to draw for a WMO code, or nothing for one that means nothing to us. */
        fun of(code: Int): WeatherKind? = KINDS[code]
    }
}

private typealias Step = DrawScope.(Color) -> Unit

/** The weight of every line, in units of the grid: a little more than the stem of the temperature beside it. */
private const val LINE = 1.85

private fun path(data: String): Path = PathParser().parsePathString(data).toPath()

private fun stroke(width: Double) = Stroke(width.toFloat(), cap = StrokeCap.Round, join = StrokeJoin.Round)

private fun line(data: String, width: Double = LINE): Step {
    val path = path(data)
    return { colour -> drawPath(path, colour, style = stroke(width)) }
}

private class Circle(val x: Double, val y: Double, val r: Double)

/** Where two circles cross, the upper of the two points. */
private fun crossing(a: Circle, b: Circle): Pair<Double, Double> {
    val dx = b.x - a.x
    val dy = b.y - a.y
    val d = hypot(dx, dy)
    val along = (a.r * a.r - b.r * b.r + d * d) / (2 * d)
    val half = sqrt(max(0.0, a.r * a.r - along * along))
    val mx = a.x + dx * along / d
    val my = a.y + dy * along / d
    val one = mx + dy * half / d to my - dx * half / d
    val two = mx - dy * half / d to my + dx * half / d
    return if (one.second < two.second) one else two
}

/** An arc of a circle, clockwise on the display, from where the line is. */
private fun arc(c: Circle, from: Pair<Double, Double>, to: Pair<Double, Double>): String {
    val turn = (atan2(to.second - c.y, to.first - c.x) - atan2(from.second - c.y, from.first - c.x)).mod(2 * PI)
    return "A${c.r} ${c.r} 0 ${if (turn > PI) 1 else 0} 1 ${to.first} ${to.second}"
}

/** The outline of a cloud: three lobes on a flat foot. */
private fun cloud(x: Double, y: Double, k: Double): String {
    fun at(cx: Double, cy: Double, r: Double) = Circle(x + cx * k, y + cy * k, r * k)
    val left = at(7.1, 14.7, 3.8)
    val top = at(11.5, 11.5, 4.9)
    val right = at(16.8, 14.2, 4.3)
    val foot = y + 18.5 * k
    val start = left.x to foot
    val end = right.x to foot
    val one = crossing(left, top)
    val two = crossing(top, right)
    return "M${end.first} ${foot}H${start.first}${arc(left, start, one)}${arc(top, one, two)}${arc(right, two, end)}Z"
}

private fun raised() = line(cloud(1.2, -3.4, .9))

/** A ring and eight rays. [hidden] are the rays that something stands in front of, clockwise from the one that points right. */
private fun sun(cx: Double, cy: Double, r: Double, from: Double, to: Double, hidden: Set<Int> = emptySet()): String {
    val rays = (0 until 8).filter { it !in hidden }.joinToString("") {
        val c = cos(it * PI / 4)
        val s = sin(it * PI / 4)
        "M${cx + c * from} ${cy + s * from}L${cx + c * to} ${cy + s * to}"
    }
    return "M${cx + r} ${cy}A$r $r 0 1 1 ${cx - r} ${cy}A$r $r 0 1 1 ${cx + r} ${cy}Z$rays"
}

/** A crescent: the outline of a disc with a bite taken out of it by another. [turn] is where the bite is, in radians. */
private fun moon(cx: Double, cy: Double, r: Double, turn: Double = -.7): String {
    val bite = Circle(cx + cos(turn) * r * .62, cy + sin(turn) * r * .62, r * .84)
    val dx = bite.x - cx
    val dy = bite.y - cy
    val d = hypot(dx, dy)
    val along = (r * r - bite.r * bite.r + d * d) / (2 * d)
    val half = sqrt(r * r - along * along)
    val mx = cx + dx * along / d
    val my = cy + dy * along / d
    val a = "${mx + dy * half / d} ${my - dx * half / d}"
    val z = "${mx - dy * half / d} ${my + dx * half / d}"
    return "M${z}A$r $r 0 1 1 ${a}A${bite.r} ${bite.r} 0 0 0 ${z}Z"
}

/** Draws [behind] with a gap where the cloud passes before it, and then the cloud: two shapes that never touch. */
private fun before(behind: String, x: Double, y: Double, k: Double): List<Step> {
    val front = path(cloud(x, y, k))
    return listOf(
        line(behind),
        {
            drawPath(front, Color.Black, blendMode = BlendMode.Clear)
            drawPath(front, Color.Black, style = stroke(LINE + 2.7), blendMode = BlendMode.Clear)
        },
        { colour -> drawPath(front, colour, style = stroke(LINE)) },
    )
}

/** The sun or the moon, high on the left, behind a cloud that stands lower on the right. */
private fun lit(day: Boolean, high: Boolean) = before(
    if (day) sun(8.3, if (high) 7.2 else 8.6, 3.1, 5.6, 7.3, setOf(0, 1, 2)) else moon(8.6, if (high) 7.0 else 8.4, 5.4, -.55),
    3.2, if (high) -.6 else 2.6, .84,
)

private fun fall(y: Double, length: Double, vararg xs: Double) = line(xs.joinToString("") { "M$it ${y}l${-length * .34} $length" })

private fun dots(vararg points: Pair<Double, Double>): Step = { colour ->
    for ((x, y) in points) drawCircle(colour, 1.05f, Offset(x.toFloat(), y.toFloat()))
}

private fun flakes(vararg points: Pair<Double, Double>) = line(
    points.joinToString("") { (x, y) ->
        (0 until 3).joinToString("") {
            val dx = sin(it * PI / 3) * 2.3
            val dy = cos(it * PI / 3) * 2.3
            "M${x - dx} ${y - dy}L${x + dx} ${y + dy}"
        }
    },
    1.15,
)

private fun bolt(x: Double) = line("M${12.9 + x} 16.4l-2.5 3.5h3.3l-2 3.3")
