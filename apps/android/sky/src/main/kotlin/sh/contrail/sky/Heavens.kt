package sh.contrail.sky

import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * Where the sun and the moon really stand, and which way the camera looks. Everything is worked out
 * from the time and the place, so that a display woken at any moment shows the sky of that moment.
 * Angles are degrees here, and bearings are counted from north through east.
 *
 * This is `almanac.js` of the sky in the receiver for Linux, in Kotlin.
 */
internal class Heavens(
    val lat: Double,
    private val sunAt: (Double) -> Body,
    private val moonAt: (Double) -> Body,
) {
    /** A body in the sky: how far past its highest point it is, how far north of the equator of the sky, and where it is seen. */
    class Body(val past: Double, val dec: Double, val height: Double, val bearing: Double)

    /** Where they are `s` seconds into this heaven's count of time. */
    fun sun(s: Double) = sunAt(s)

    fun moon(s: Double) = moonAt(s)

    private class Night(val highest: Double, val over: Double, val side: Int, val peak: Double)

    /** Where the moon is for the camera: its bearing, or, while it stands too high to be in the picture, a straight line between where it left and where it comes back. */
    private fun moonBearing(s: Double, night: Night): Double {
        val moon = moon(s)
        if (moon.height <= MOON_LEAVES || night.over <= 0) return moon.bearing
        val c1 = night.highest - night.over
        val c2 = night.highest + night.over
        val z1 = moon(c1).bearing
        val z2 = moon(c2).bearing
        val line = z1 + night.side * (arc(night.side * (night.peak - z1)) + arc(night.side * (z2 - night.peak))) * (s - c1) / (c2 - c1)
        return moon.bearing + smooth(MOON_LEAVES, MOON_LOST, moon.height) * half(line - moon.bearing)
    }

    /**
     * The bearing the camera looks along at a moment. It turns so slowly that nobody sees it: never
     * faster than 0.03 degrees a second.
     *
     * While the sun is low the camera looks its way and keeps it a little left of the middle, so that
     * sunrise, sunset and the glow of both happen in the picture. While the sun is high the camera lets
     * it go, and looks across the light, where the sky is bluest and the clouds are lit from the side.
     * At night it goes round by the half of the sky where the moon rides, back to where the sun will
     * come up, and holds the moon in the same gap if it is up for long enough.
     *
     * [aside] is how far to the right of the sun the camera looks while it holds on to it.
     */
    fun cameraBearing(s: Double, aside: Double): Double {
        // Twice, because the sun does not keep quite the same pace all year.
        fun noonNear(at: Double): Double {
            val first = at - sun(at).past / PACE
            return first - sun(first).past / PACE
        }

        val noon = noonNear(s)
        val top = sun(noon)
        val since = (s - noon) * PACE
        val high = pastAt(lat, top.dec, LOW_ENDS)

        if (abs(since) < high) {
            // The sun goes round by the south, or by the north.
            val side = if (lat > top.dec) 1 else -1
            val peak = if (side > 0) 180.0 else 0.0
            val t1 = noon - high / PACE
            val t2 = noon + high / PACE
            val a1 = sun(t1).bearing
            val a2 = sun(t2).bearing
            val round = if (high >= 180) 360.0 else arc(side * (peak - a1)) + arc(side * (a2 - peak))
            // Near the top of the sky the sun's bearing swings round in minutes: the camera follows a straight line instead.
            val line = a1 + side * round * (s - t1) / (t2 - t1)
            val swing = min(SWING, 4 * max(0.0, top.height - LOW_ENDS)) * smooth(0.0, 1.0, 1 - abs(since) / high)
            return (line + aside - side * swing).mod(360.0)
        }

        // The noon that the night belongs to: the one before it.
        val from = if (since >= 0) noon else noonNear(noon - DAY)
        val day = if (since >= 0) top else sun(from)
        val low = pastAt(lat, day.dec, LOW_BEGINS)
        val gone = (s - from) * PACE
        if (gone <= low || gone >= 360 - low) return (sun(s).bearing + aside).mod(360.0)

        val side = if (lat > day.dec) 1 else -1
        val peak = if (side > 0) 180.0 else 0.0
        val tN = from + low / PACE
        val tD = from + (360 - low) / PACE
        val long = tD - tN
        val a3 = sun(tN).bearing
        val a4 = sun(tD).bearing
        val wide = if (low <= 0) 0.0 else arc(side * (a3 - peak)) + arc(side * (peak - a4))
        // The long way round would be too fast in a short night: the camera then stays with the glow along the horizon.
        val turn = if (wide / long <= NIGHT_PACE) -side * wide else side * (360 - wide)
        fun lineAt(t: Double) = a3 + turn * (t - tN) / long

        // The moon: from when it is up at night to when it is not, if that is long enough to turn to it and back.
        val mid = (tN + tD) / 2
        val m0 = moon(mid)
        val moonPace = half(moon(mid + 600).past - m0.past) / 600
        val highest = mid - m0.past / moonPace
        val up = pastAt(lat, m0.dec, MOON_COUNTS) / moonPace
        val ta = max(tN, highest - up)
        val tb = min(tD, highest + up)
        var swing = 0.0
        if (tb > ta) {
            val moonSide = if (lat > m0.dec) 1 else -1
            val night = Night(highest, pastAt(lat, m0.dec, MOON_LOST) / moonPace, moonSide, if (moonSide > 0) 180.0 else 0.0)
            // How far the moon is from the line, at 17 moments of its time. The two go round the sky in different
            // ways, so this is followed in steps too short to lose a whole turn: once from the start, the short way
            // round at first (`out`), and once from the end (`back`). A full moon stands straight across from the
            // sun, and which way is short is then decided a hair off the middle, so that rounding cannot change its mind.
            val step = (tb - ta) / STEPS
            fun short(a: Double) = half(a - 1e-4) + 1e-4
            val apart = DoubleArray(STEPS + 1) { moonBearing(ta + it * step, night) - lineAt(ta + it * step) }
            val out = DoubleArray(STEPS + 1)
            val back = DoubleArray(STEPS + 1)
            out[0] = short(apart[0])
            for (i in 1..STEPS) out[i] = out[i - 1] + half(apart[i] - apart[i - 1])
            back[STEPS] = short(apart[STEPS])
            for (i in STEPS - 1 downTo 0) back[i] = back[i + 1] - half(apart[i + 1] - apart[i])
            val outward = Sums(out, step)
            val homeward = Sums(back, step)
            val at = clamp((s - ta) / step, 0.0, STEPS.toDouble())
            val i = min(STEPS - 1, floor(at).toInt())
            val f = at - i
            // Does it get all the way? Only then, and only while it is with the moon, may the count change from
            // `out` to `back`: the two are then the same bearing.
            val lit = smooth(0.03, 0.12, litOf(sun(mid), m0))
            var arrives = lit >= 1 && outward.all >= 1
            if (arrives) {
                val k = min(STEPS - 1, outward.come.indexOfFirst { it > 1 } - 1)
                val a = quick(out[k])
                val d = quick(out[k + 1]) - a
                val rest = (1 - outward.come[k]) / step
                val g = clamp(if (abs(d) < 1e-12) rest / a else (sqrt(a * a + 2 * d * rest) - a) / d)
                arrives = homeward.go(k, g) >= 1
            }
            swing = when {
                !arrives -> lit * minOf(1.0, outward.come(i, f), outward.go(i, f)) * mix(out[i], out[i + 1], f)
                outward.come(i, f) >= 1 -> min(1.0, homeward.go(i, f)) * mix(back[i], back[i + 1], f)
                else -> outward.come(i, f) * mix(out[i], out[i + 1], f)
            }
        }
        return (lineAt(s) + aside + swing).mod(360.0)
    }

    /** The camera turns to the moon and away from it only as fast as it may: the further apart, the slower. [come] adds that up from the start and [go] from the end, each a share of the whole turn. */
    private class Sums(private val far: DoubleArray, private val step: Double) {
        val come = DoubleArray(STEPS + 1)
        private val left = DoubleArray(STEPS + 1)

        init {
            for (i in 1..STEPS) come[i] = come[i - 1] + (quick(far[i - 1]) + quick(far[i])) / 2 * step
            for (i in STEPS - 1 downTo 0) left[i] = left[i + 1] + (quick(far[i]) + quick(far[i + 1])) / 2 * step
        }

        val all get() = come[STEPS]

        fun come(i: Int, f: Double) = come[i] + (quick(far[i]) * f + (quick(far[i + 1]) - quick(far[i])) * f * f / 2) * step

        fun go(i: Int, f: Double) =
            left[i + 1] + (quick(far[i + 1]) * (1 - f) + (quick(far[i]) - quick(far[i + 1])) * (1 - f) * (1 - f) / 2) * step
    }

    companion object {
        const val DAY = 86_400.0

        /** Degrees a second that the sun goes round. */
        private const val PACE = 360 / DAY
        private const val LOW_BEGINS = -6.0
        private const val LOW_ENDS = 20.0
        private const val SWING = 110.0

        // The moon counts from the first height. Above the second it leaves the picture, above the third its bearing is not followed.
        private const val MOON_COUNTS = 6.0
        private const val MOON_LEAVES = 44.0
        private const val MOON_LOST = 50.0
        private const val MOON_PACE = 0.018
        private const val NIGHT_PACE = 0.011
        private const val STEPS = 16

        private fun quick(a: Double) = MOON_PACE / max(abs(a), 4.0)

        /** An arc that cannot be negative, whatever rounding makes of it. */
        private fun arc(a: Double) = a.mod(360.0).let { if (it > 330) it - 360 else it }

        private class Place(val ra: Double, val dec: Double, val lon: Double)

        // The low-precision formulae of the Astronomical Almanac: good to a fraction of a degree, which is a pixel or
        // two here. `n` is days since noon on the first of January 2000, in Greenwich.
        private fun equatorial(lon: Double, lat: Double, n: Double): Place {
            val tilt = 23.439 - 0.0000004 * n
            return Place(
                atan2(cosD(tilt) * cosD(lat) * sinD(lon) - sinD(tilt) * sinD(lat), cosD(lat) * cosD(lon)) / RAD,
                asin(sinD(tilt) * cosD(lat) * sinD(lon) + cosD(tilt) * sinD(lat)) / RAD,
                lon,
            )
        }

        private fun sunOf(n: Double): Place {
            val g = 357.528 + 0.9856003 * n
            return equatorial(280.46 + 0.9856474 * n + 1.915 * sinD(g) + 0.02 * sinD(2 * g), 0.0, n)
        }

        private fun moonOf(n: Double): Place {
            val t = n / 36525
            fun s(a: Double, b: Double) = sinD(a + b * t)
            val lon = 218.32 + 481267.881 * t + 6.29 * s(135.0, 477198.87) - 1.27 * s(259.3, -413335.36) +
                0.66 * s(235.7, 890534.22) + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03)
            val lat = 5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89) - 0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21)
            return equatorial(lon, lat, n)
        }

        /** 0 for a new moon and 0.5 for a full one. */
        fun phase(n: Double) = (moonOf(n).lon - sunOf(n).lon).mod(360.0) / 360

        private fun seen(lat: Double, dec: Double, past: Double, drop: Double = 0.0): Body {
            val height = asin(clamp(sinD(lat) * sinD(dec) + cosD(lat) * cosD(dec) * cosD(past), -1.0, 1.0)) / RAD
            return Body(
                past = past,
                dec = dec,
                // The moon is near enough to stand lower from the ground than from the middle of the earth.
                height = height - drop * cosD(height),
                bearing = (atan2(-cosD(dec) * sinD(past), sinD(dec) * cosD(lat) - cosD(dec) * cosD(past) * sinD(lat)) / RAD).mod(360.0),
            )
        }

        /** How far from its highest point a body passes a height, 0 when it never gets that high and 180 when it never gets that low. */
        private fun pastAt(lat: Double, dec: Double, height: Double): Double {
            val c = (sinD(height) - sinD(lat) * sinD(dec)) / (cosD(lat) * cosD(dec))
            return if (c >= 1) 0.0 else if (c <= -1) 180.0 else acos(c) / RAD
        }

        /** The real sky over a place, in seconds since 1970. */
        fun real(lat: Double, lon: Double): Heavens {
            fun body(of: (Double) -> Place, drop: Double) = { s: Double ->
                val n = s / DAY - 10957.5
                val b = of(n)
                seen(lat, b.dec, half(280.46061837 + 360.98564736629 * n + lon - b.ra), drop)
            }
            return Heavens(lat, body(::sunOf, 0.0), body(::moonOf, 0.95))
        }

        /**
         * The one of the previews, in seconds into a model day. The sun is up from 6.1 to 18.9 and stands 64
         * degrees high at 12.5: a day in spring, 34 degrees from the equator.
         */
        fun model(south: Boolean, phase: Double): Heavens {
            val lat = if (south) -34.0 else 34.0
            val dec = if (south) -8.0 else 8.0
            fun sunPast(s: Double) = half((s / 3600 - 12.5) * 15)
            return Heavens(
                lat,
                { s -> seen(lat, dec, sunPast(s)) },
                { s -> seen(lat, dec * cosD(360 * phase), half(sunPast(s) - phase * 360)) },
            )
        }

        /** A height as it is seen: the air lifts what is near the horizon by about half a degree. */
        fun lifted(height: Double) =
            height + 1.02 / tan((max(height, -1.0) + 10.3 / (max(height, -1.0) + 5.11)) * RAD) / 60 * smooth(-5.0, -1.0, height)

        /** How much of the moon is lit, 0 to 1, from how far it stands from the sun. */
        fun litOf(sun: Body, moon: Body) =
            (1 - (sinD(sun.dec) * sinD(moon.dec) + cosD(sun.dec) * cosD(moon.dec) * cosD(sun.past - moon.past))) / 2
    }
}
