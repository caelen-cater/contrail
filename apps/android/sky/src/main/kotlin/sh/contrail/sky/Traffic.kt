package sh.contrail.sky

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * The aircraft and the trails they leave. Nothing is remembered from one frame to the next: which flights there are,
 * where each one is and how old every part of its trail is all follow from the time and a number for the place. A
 * display that has just been switched on therefore shows the same sky as one that has been watching all afternoon,
 * old trails included.
 *
 * A trail is laid on a flat layer far overhead, so it narrows towards the horizon, and an aircraft that flies away
 * gets smaller and slower, as it does from the ground. This is `traffic.js` of the receiver for Linux.
 */
internal class Traffic {
    class Trail {
        var headEast = 0.0
        var headNorth = 0.0
        var axisEast = 0.0
        var axisNorth = 0.0
        var leeEast = 0.0
        var leeNorth = 0.0
        var pace = 0.0
        var age = 0.0
        var life = 0.0
        var spread = 0.0
        var mark = 0.0
    }

    class Craft {
        var east = 0.0
        var north = 0.0
        var headingEast = 0.0
        var headingNorth = 0.0
        var beat = 0.0
    }

    // Written over at every call, so that a frame leaves nothing behind for the garbage collector.
    private val trailStore = ArrayList<Trail>()
    private val craftStore = ArrayList<Craft>()
    var trailCount = 0
        private set
    var craftCount = 0
        private set

    fun trail(i: Int) = trailStore[i]

    fun craft(i: Int) = craftStore[i]

    private class Flight(
        val enters: Double, val east: Double, val north: Double, val headingEast: Double, val headingNorth: Double,
        val speed: Double, val crossing: Double, val lasts: DoubleArray, val spread: Double, val mark: Double,
    )

    private val kept = object : LinkedHashMap<String, Flight>() {
        override fun removeEldestEntry(eldest: Map.Entry<String, Flight>) = size > KEPT
    }

    // The flights of the sky that is on the display, by their numbers: a frame asks for the same dozen again and again.
    private var latest: Sky? = null
    private var latestAspect = 0.0
    private val flights = HashMap<Int, Flight>()

    private fun flightOf(k: Int, sky: Sky, aspect: Double): Flight {
        if (latest !== sky || latestAspect != aspect) {
            latest = sky
            latestAspect = aspect
            flights.clear()
        }
        return flights.getOrPut(k) { kept.getOrPut("$k|${sky.key}|${floor(aspect * 1000)}") { flight(k, sky, aspect) } }
    }

    /** Every flight whose trail can still be seen at a moment of the scene's clock. */
    fun at(t: Double, sky: Sky, aspect: Double) {
        val slot = floor(t / EVERY).toInt()
        trailCount = 0
        craftCount = 0
        // Seen from below, a trail is drawn out towards the side the wind beneath it blows to.
        val wind = hypot(sky.stream[0], sky.stream[1]).takeIf { it > 0 } ?: 1.0
        val leeEast = (sky.stream[0] * SHEAR_COS - sky.stream[1] * SHEAR_SIN) / wind
        val leeNorth = (sky.stream[0] * SHEAR_SIN + sky.stream[1] * SHEAR_COS) / wind
        for (k in slot + 1 downTo slot - BACK) {
            val f = flightOf(k, sky, aspect)
            val even = k % 2 == 0
            val lasting = even || f.lasts[0] < 0.2 + sky.damp * 0.5
            val life = if (lasting) {
                EVERY * (if (even) mix(3.0, 3.8, f.lasts[1]) else mix(1.4, 2.8, f.lasts[1])) * (0.85 + 0.3 * sky.damp)
            } else {
                mix(14.0, 42.0, f.lasts[2])
            }
            val flown = t - f.enters
            if (flown < -LEAD || flown > f.crossing + life + 40) continue
            val east = f.east + f.headingEast * f.speed * flown
            val north = f.north + f.headingNorth * f.speed * flown
            // Each part of the trail stays in the air it was left in, and that air moves: seen from the aircraft the
            // trail streams away along its own line, a little off the line of flight.
            val awayEast = f.headingEast * f.speed - sky.stream[0]
            val awayNorth = f.headingNorth * f.speed - sky.stream[1]
            val pace = hypot(awayEast, awayNorth)
            if (trailCount == trailStore.size) trailStore += Trail()
            val trail = trailStore[trailCount++]
            trail.headEast = east
            trail.headNorth = north
            trail.axisEast = awayEast / pace
            trail.axisNorth = awayNorth / pace
            trail.leeEast = leeEast
            trail.leeNorth = leeNorth
            trail.pace = pace
            trail.age = flown + LEAD
            trail.life = life
            trail.spread = f.spread
            trail.mark = f.mark
            if (flown > -8 && flown < f.crossing + 8) {
                if (craftCount == craftStore.size) craftStore += Craft()
                val craft = craftStore[craftCount++]
                craft.east = east
                craft.north = north
                craft.headingEast = f.headingEast
                craft.headingNorth = f.headingNorth
                // Every aircraft blinks to its own count.
                craft.beat = f.mark * 37 % 1300 / 1300
            }
        }
    }

    private companion object {
        // One flight comes into the picture in every stretch of this many seconds, and stays in it for at least STAY
        // of them, so there is always an aircraft to be seen. Every second flight leaves a trail that outlasts the
        // next two: that is the old, spread trail that is always there as well.
        const val EVERY = 160.0
        const val STAY = 1.45

        /** Seconds an aircraft has been flying before it reaches the start of its way. */
        const val LEAD = 70.0

        /** How many flights ago a trail can still be from. */
        const val BACK = 9
        const val KEPT = 28

        // The wind a little further down blows this far round from the wind up there.
        val SHEAR_COS = cos(0.7)
        val SHEAR_SIN = sin(0.7)

        /** Where a flight crosses the picture: x and y of two points, 0 to 1 from the top left. */
        fun course(dice: Dice): DoubleArray {
            val kind = dice.roll()
            val flip = dice.roll() < 0.5
            val way: DoubleArray
            if (kind < 0.6) {
                // From one side of the picture to the other, well above the lower corners.
                val y0 = mix(0.1, 0.52, dice.roll())
                var y1 = mix(0.06, 0.5, dice.roll())
                if (abs(y1 - y0) < 0.09) y1 = if (y0 > 0.3) y0 - 0.14 else y0 + 0.14
                way = doubleArrayOf(-0.05, y0, 1.05, y1)
            } else if (kind < 0.8) {
                // In from the side and out through the top, which is overhead.
                val y0 = mix(0.2, 0.56, dice.roll())
                way = doubleArrayOf(-0.05, y0, mix(0.35, 0.95, dice.roll()), -0.05)
            } else {
                // Out of the distance: it comes up from the horizon, where its trail narrows to a point, between the
                // clock and the right edge, and no part of its way lies behind the clock.
                val low = mix(0.74, 0.84, dice.roll())
                val x0 = mix(0.44, 0.9, dice.roll())
                var x1 = mix(0.12, 0.9, dice.roll())
                val reach = (low - 0.62) / (low + 0.05)
                if (x0 + (x1 - x0) * reach < 0.39) x1 = x0 + (0.39 - x0) / reach
                return if (dice.roll() < 0.5) doubleArrayOf(x0, low, x1, -0.05) else doubleArrayOf(x1, -0.05, x0, low)
            }
            return if (flip) doubleArrayOf(1 - way[0], way[1], 1 - way[2], way[3]) else way
        }

        /**
         * Flight number [k]: its way across the layer, when, how fast, and what its trail is like. The camera's
         * bearing when it is half way picks the patch of sky it crosses, so that it crosses the picture.
         */
        fun flight(k: Int, sky: Sky, aspect: Double): Flight {
            val dice = Dice(((k + 20011) * -2048144777) xor sky.spot)
            val way = course(dice)
            val a = Camera.onLayer(way[0], way[1], aspect)
            val b = Camera.onLayer(way[2], way[3], aspect)
            val length = hypot(b[0] - a[0], b[1] - a[1])
            // The part of its way on which it is in the picture, a little inside the edges.
            var first = 1.0
            var last = 0.0
            for (i in 0..64) {
                val at = Camera.layerSpot(a[0] + (b[0] - a[0]) * i / 64, a[1] + (b[1] - a[1]) * i / 64, aspect) ?: continue
                if (at[0] > 0.03 && at[0] < 0.97 && at[1] > 0.03 && at[1] < 0.9) {
                    first = min(first, i / 64.0)
                    last = max(last, i / 64.0)
                }
            }
            // As fast as aircraft are. One whose way is short flies it slowly enough to be seen for as long as the others.
            val crossing = max(length / mix(0.016, 0.022, dice.roll()), STAY * EVERY / max(0.2, last - first))
            val enters = k * EVERY + (dice.roll() - 0.5) * 0.3 * EVERY - first * crossing
            val bearing = sky.bearingIn(enters + crossing / 2 - sky.at)
            val turn = doubleArrayOf(cosD(bearing), sinD(bearing))
            val start = Camera.toWorld(a[0], a[1], turn)
            val end = Camera.toWorld(b[0], b[1], turn)
            return Flight(
                enters, start[0], start[1], (end[0] - start[0]) / length, (end[1] - start[1]) / length, length / crossing, crossing,
                // Most trails stay for minutes and spread. In dry air they are gone a few lengths behind the aircraft.
                doubleArrayOf(dice.roll(), dice.roll(), dice.roll()), mix(0.75, 1.3, dice.roll()), dice.roll() * 200,
            )
        }
    }
}
