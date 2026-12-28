package sh.contrail.sky

import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The sky: a painted sky that follows the real day, with the aircraft and the trails that give Contrail its name.
 *
 * It is the sky of the receiver for Linux (`ui/screens/sky/scene`): the same shaders, and `scene.js` in Kotlin. The sky
 * itself is slow to paint, so it is painted into a picture that is not shown, a few rows at a time, and the display
 * fades from each finished sky to the next: slow clouds need no more movement than that. Over the two skies the trails
 * and the aircraft are drawn at the display's own size.
 *
 * On a graphics card there is a new sky every second or few, and a frame for every step of an aircraft. A device that
 * cannot keep up draws fewer frames and paints its skies less often and coarser. One whose processor draws every frame
 * gets a calm sky: a finished picture, with the trails of its moment, made again for every minute of the clock.
 *
 * All of it is called from the thread that has the graphics card. [clock] is in milliseconds and never goes back.
 */
class Scene(private val gl: Gl, private val clock: () -> Double, private val wall: () -> Long) {
    /** A rectangle in pixels from the top left, with round corners. */
    data class Glass(val x: Float, val y: Float, val width: Float, val height: Float, val radius: Float, val solid: Float)

    /** Hears what the picture is like, whenever there is a new one. The first few moments have only a coarse sky, which is not worth a look. */
    var onLook: (Look) -> Unit = {}

    private class Painted(val t: Double, val sky: Sky, val colours: Colours, val shine: Double, val values: Stage.Values)

    private class Job(
        val slot: Int, val painted: Painted, val width: Int, val height: Int, val began: Double,
        /** How long from its beginning it will be fully shown, how long it takes to come in, and the moment before which it does not begin to. */
        val lead: Double, val span: Double, val at: Double, val first: Boolean,
    ) {
        var rows = 0
        var spent = 0.0
        var done = 0.0
        var look: Look? = null
    }

    private val stage = Stage(gl)
    private val traffic = Traffic()
    private val ribbons = Ribbons()
    private val ribbonsBefore = Ribbons()
    private var world = World(wall())
    private var glass = emptyList<Glass>()
    private var width = 0
    private var height = 0

    private val calm = SOFTWARE.containsMatchIn(gl.renderer)
    private var dear = 0
    private var tooDear = false

    /** Whether the sky moves. */
    val moves get() = !calm && !tooDear

    private var started = false
    private var old = 0
    private var fresh = 0
    private val shown = arrayOfNulls<Painted>(3)
    private var fadeBegan = 0.0
    private var fadeSpan = 0.0
    private var job: Job? = null
    private var dirty = false

    /** When a calm sky is made again. */
    private var nextMinute: Double? = null

    // How this device is doing: which of RUNGS, how the last skies fared on it, when it last moved down, and how long it
    // then waits before it tries a finer one.
    private var rung = 0
    private var heavy = 0
    private var light = 0
    private var fell = 0.0
    private var patience = 10_000.0

    /** Milliseconds this device needs to paint a pixel of sky: just now, and over a whole sky. */
    private var pixelCost = 4e-5
    private var skyCost = 4e-5

    /** And what a pixel cost in each band of the last sky, from the foot up: the horizon is many times dearer than the top. */
    private val bands = DoubleArray(BANDS)
    private var pressure = 1.0
    private var rate = 0
    private var cost = 4.0
    private var slow = 0
    private var quick = 0
    private var samples = 0
    private var sampled = 0.0
    private var due = 0.0

    /** Where in the width of the picture the low sun is held, and where the face now says it should be. */
    private var hold: Double? = null
    private var holdAt = 0.0
    private var wanted: Double? = null

    private class Drift(val x: Double, val y: Double, val around: Double)

    private var driftAt: Double? = null
    private val drifts = HashMap<String, Drift>()

    // What the last sky was, for weather that changes.
    private var given: Sky? = null
    private var givenWeather: World.Report? = null
    private var easing = 0.0

    fun moon(width: Int, height: Int, pixels: ByteBuffer) = stage.moon(width, height, pixels)

    fun size(width: Int, height: Int) {
        if (this.width == width && this.height == height) return
        this.width = width
        this.height = height
        restart()
    }

    /** The place and the weather. The time is the scene's own. */
    fun world(next: World) {
        if (next.copy(now = 0) == world.copy(now = 0)) return
        val moved = next.lat != world.lat || next.lon != world.lon || next.hour != world.hour
        world = next
        if (!started) return
        // Another place is another sky, and another report changes this one: on a sky that moves with its next ones.
        if (moved) restart() else if (!moves) renew(0.0)
    }

    /** The glass in front of the sky, which is frosted, and where in the width of the picture the face leaves room for a low sun. */
    fun face(glass: List<Glass>, gap: Double) {
        if (glass != this.glass) {
            this.glass = glass
            dirty = true
            if (!moves) due = 0.0
        }
        wanted = gap
    }

    /** Begins afresh with the sky of this moment, after a pause in which nobody looked. */
    fun wake() = restart()

    /** Gives back most of the memory for as long as nobody looks. */
    fun sleep() {
        restart()
        stage.empty()
    }

    private fun restart() {
        started = false
        job = null
        nextMinute = null
        driftAt = null
        given = null
        hold = null
    }

    private fun now() = (wall() / 1000.0) - EPOCH

    // ------------------------------------------------------------------ what happens when

    /**
     * Does the next thing: a frame when one is due, and rows of sky in the time between. Gives the milliseconds after
     * which it wants to be called again. [present] puts a frame on the display once it is drawn.
     */
    fun turn(present: () -> Unit): Long {
        if (width == 0 || height == 0) return 100
        var now = clock()
        if (!started) {
            begin()
            draw(clock(), false)
            present()
            return 0
        }
        val waiting = job
        if (waiting != null && waiting.done > 0 && fadeSpan == 0.0 && now >= waiting.at - 4) promote(now)
        if (fadeSpan > 0 && now - fadeBegan >= fadeSpan - if (moves) 0.0 else CALM_STEP / 2) {
            fadeSpan = 0.0
            dirty = true
        }
        val showing = moves || fadeSpan > 0 || dirty
        if (showing && now >= due - 1) {
            val timed = moves && now - sampled > if (samples < 12) 500 else 3000
            draw(now, timed)
            if (timed) {
                val took = clock() - now
                sampled = now
                samples++
                pace(took)
            }
            present()
            val gap = if (moves) 1000.0 / RATES[rate] else CALM_STEP
            due = max(due + gap, now + gap / 2)
            now = clock()
        }
        val toFrame = if (moves || fadeSpan > 0 || dirty) due - now else Double.POSITIVE_INFINITY
        val making = job
        if (making != null && making.done == 0.0) {
            // As many rows as fit before the next frame, so that it is not late.
            val room = min(if (moves) BUDGET else CALM_BUDGET, toFrame - 2)
            if (room >= 3) {
                paintSome(making, room)
                return if (moves) 1 else REST
            }
        }
        val toPromote = making?.takeIf { it.done > 0 && fadeSpan == 0.0 }?.let { it.at - now } ?: Double.POSITIVE_INFINITY
        if (making == null && !moves) {
            // A calm sky is made again for every minute of the clock, and comes in as the digits change. It is begun as
            // long before as this device needs to paint it.
            val lead = clamp(skyCost * calmWidth() * calmHeight() * 2.5 + 1000, 2500.0, 30_000.0)
            val minute = nextMinute ?: run {
                val left = (MINUTE - wall() % MINUTE).toDouble()
                now + if (left < lead + 10_000) left + MINUTE else left
            }.also { nextMinute = it }
            if (fadeSpan > 0 || now < minute - lead) return min(toFrame, minute - lead - now).toLong().coerceIn(1, 60_000)
            renew(minute - now)
            nextMinute = null
            return 0
        }
        return min(toFrame, toPromote).coerceIn(0.0, 1000.0).toLong()
    }

    /**
     * How long the very first picture took, in milliseconds, and not one after a new start. Some drivers build a shader
     * only when it is first drawn with, and let nobody else draw meanwhile. It is one call, so nothing can come between.
     */
    var firstStroke = 0.0
        private set

    /** A small sky at once, for a first measure of this device, and a whole one as soon as it is painted. */
    private fun begin() {
        started = true
        val painted = valuesFor(now())
        val rows = QUICK
        val columns = max(2, rows * width / height)
        val began = clock()
        stage.aim(0, columns, rows, painted.values)
        stage.paint(0, 0, rows)
        val took = clock() - began
        if (firstStroke == 0.0) firstStroke = took
        pixelCost = max(2e-5, took / (columns * rows))
        skyCost = pixelCost
        bands.fill(0.0)
        pressure = 1.0
        stage.finish(0, spread())
        shown[0] = painted
        old = 0
        fresh = 0
        fadeSpan = 0.0
        due = clock()
        sampled = due
        if (moves) {
            val on = if (lasts(rung) > 1200) RUNGS.size - 1 else rung
            plan(FIRST_FADE + 300, FIRST_FADE, 0.0, on, first = true)
        } else {
            plan(CALM_FADE, CALM_FADE, 0.0, 0, first = true)
        }
    }

    /** Starts on the next sky. */
    private fun plan(lead: Double, span: Double, at: Double, on: Int, first: Boolean = false) {
        val painted = valuesFor(now() + lead / 1000)
        val slot = (0..2).first { it != old && it != fresh }
        val rows = paintedRows(on)
        val columns = max(2, (rows * width.toDouble() / height).roundToInt())
        stage.aim(slot, columns, rows, painted.values)
        job = Job(slot, painted, columns, rows, clock(), lead, span, at, first)
    }

    /** A calm sky for a moment that is so many milliseconds from now. */
    private fun renew(ahead: Double) {
        if (job != null) return
        plan(ahead + CALM_FADE, CALM_FADE, if (ahead > 0) clock() + ahead - CALM_STEP else 0.0, 0)
    }

    private fun paintedRows(on: Int): Int {
        val least = ceil(height / 2.0)
        val most = max(least, min(height.toDouble(), FINEST * sqrt(16.0 / 9 * height / width)))
        return clamp(most * RUNGS[on].fine, least, most).roundToInt()
    }

    private fun calmHeight() = paintedRows(0)

    private fun calmWidth() = calmHeight() * width / height

    /** How long a sky of a rung takes this device, in milliseconds, painted a few rows at a time between frames. */
    private fun lasts(on: Int): Double {
        val rows = paintedRows(on).toDouble()
        return skyCost * rows * rows * width / height / 0.3
    }

    /** The first rung from [from] down on which a sky is painted well within its turn, and skies do not take more than their share of the graphics card. */
    private fun fitting(from: Int): Int {
        var on = from
        while (on < RUNGS.size - 1 && (lasts(on) > RUNGS[on].serves * 800 || lasts(on) * 0.3 > RUNGS[on].serves * 1000 * SKY_SHARE)) on++
        return on
    }

    /** How far the glass blurs, in pixels of a sky's blurred copy. */
    private fun spread() = (GLASS / 100 * min(width, height) / height * Stage.SOFT_HEIGHT).toFloat()

    /**
     * How many rows this device paints in [room] milliseconds. Each band is counted at what it cost in the last sky,
     * times what the last strips say of how busy the device is now.
     */
    private fun rowsIn(room: Double, job: Job): Int {
        val h = job.height
        var rows = 0
        var left = room
        while (job.rows + rows < h) {
            val band = min(BANDS - 1, (job.rows + rows) * BANDS / h)
            val end = min(h, ceil((band + 1) * h / BANDS.toDouble()).toInt())
            val row = (if (bands[band] > 0) bands[band] * pressure else pixelCost) * job.width
            val fit = floor(left / row).toInt()
            if (fit < end - job.rows - rows) {
                rows += fit
                break
            }
            left -= (end - job.rows - rows) * row
            rows = end - job.rows
        }
        return min(h - job.rows, max(4, rows))
    }

    private fun paintSome(job: Job, room: Double) {
        val began = clock()
        val h = job.height
        if (job.rows == h) {
            job.look = read(stage.finish(job.slot, spread()), job.painted)
            job.done = clock()
            return
        }
        val rows = rowsIn(room, job)
        stage.paint(job.slot, job.rows, rows)
        val took = max(0.3, clock() - began)
        val each = took / (rows * job.width)
        pixelCost += (each - pixelCost) * 0.4
        var said = 0.0
        var known = true
        for (band in job.rows * BANDS / h until min(BANDS, ceil((job.rows + rows) * BANDS / h.toDouble()).toInt())) {
            val share = min((job.rows + rows).toDouble(), (band + 1) * h / BANDS.toDouble()) - max(job.rows.toDouble(), band * h / BANDS.toDouble())
            if (bands[band] > 0) said += bands[band] * share * job.width else known = false
            bands[band] = if (bands[band] > 0) (bands[band] + each) / 2 else each
        }
        if (known && said > 0) pressure += (clamp(took / said, 0.25, 8.0) - pressure) * 0.4
        job.rows += rows
        job.spent += took
        // A sky that is on the way to needing far longer than its turn is given up for a coarser or a rarer one at once.
        val along = max(job.rows / h.toDouble(), min(1.0, job.spent / (skyCost * job.width * h)))
        if (moves && !job.first && job.rows in h / 6..h * 7 / 10 && rung < RUNGS.size - 1 && (clock() - job.began) / along > RUNGS[rung].serves * 1500) {
            down(max(rung + 1, fitting(rung + 1)))
            plan(job.lead, job.span, 0.0, rung)
        }
    }

    private fun down(to: Int) {
        val now = clock()
        rung = to
        heavy = 0
        light = 0
        patience = if (now - fell < 120_000) min(patience * 2, 600_000.0) else 10_000.0
        fell = now
    }

    /** The finished sky comes in over the one in front. */
    private fun promote(now: Double) {
        val it = job ?: return
        val measured = it.spent / (it.width * it.height)
        // The first whole sky is the first true measure: the small one before it mostly measured the graphics card's reply.
        skyCost = if (it.first) measured else skyCost + (measured - skyCost) * 0.5
        old = fresh
        fresh = it.slot
        shown[it.slot] = it.painted
        it.look?.let(onLook)
        fadeBegan = now
        fadeSpan = it.span
        job = null
        if (!moves) {
            due = now + CALM_STEP
            return
        }
        // A sky that needs most of its turn to paint is too much for this device: the next ones serve for longer, or are
        // coarser. When three skies in a row say that a finer rung would fit, it is tried, but after each step down the
        // scene waits longer before it tries again, so that it does not go up and down all day.
        val turn = RUNGS[rung].serves * 1000
        val took = it.done - it.began
        val fits = fitting(0)
        heavy = if (took > turn * 0.85 || fits > rung) heavy + 1 else 0
        light = if (fits < rung && took < turn * 0.5) light + 1 else 0
        if (heavy >= 2 && rung < RUNGS.size - 1) {
            down(max(rung + 1, fits))
        } else if (light >= 3 && it.done - fell > patience) {
            rung = max(fits, rung - 2)
            heavy = 0
            light = 0
        }
        // The next one is fully shown when this one has come in and the next has too.
        val next = RUNGS[rung].serves * 1000
        plan(it.span + next, next, 0.0, rung)
    }

    /** Draws as many frames a second as this device can show in its share of the time, or finds that every one of them is too dear. */
    private fun pace(took: Double) {
        cost += (took - cost) * if (samples < 4) 0.6 else 0.3
        val can = SHARE * 1000 / cost
        slow = if (RATES[rate] > can) slow + 1 else 0
        quick = if (rate > 0 && RATES[rate - 1] <= can * 0.85) quick + 1 else 0
        if (slow >= 2) {
            rate = RATES.indexOfFirst { it <= can * 1.05 }.let { if (it < 0) RATES.size - 1 else it }
            slow = 0
        } else if (quick >= 10) {
            rate--
            quick = 0
        }
        dear = if (took > DEAR) dear + 1 else 0
        if (dear >= TRIAL) {
            tooDear = true
            job = null
            dirty = true
        }
    }

    // ------------------------------------------------------------------ what is drawn

    private fun flights(into: Ribbons, t: Double, from: Painted, turn: DoubleArray, strong: Double, moving: Boolean): Stage.Flights {
        val c = from.colours
        traffic.at(t, from.sky, width / height.toDouble())
        into.lay(
            traffic, width, height, turn,
            Ribbons.Light(c.highLit, DoubleArray(3) { c.sun[it] * from.shine }, from.sky.sunDir, DoubleArray(3) { c.sky[3][it] * 0.6 }, strong, t, moving),
        )
        return Stage.Flights(into, turn, t % TRAIL_CLOCK, c.highShade)
    }

    private fun draw(now: Double, timed: Boolean) {
        val a = shown[old] ?: return
        val b = shown[fresh] ?: return
        // A sky that does not move comes in by whole steps, so that a late frame does not add one.
        val f = when {
            fadeSpan == 0.0 -> 1.0
            moves -> clamp((now - fadeBegan) / fadeSpan)
            else -> clamp(((now - fadeBegan) / CALM_STEP).roundToInt() * CALM_STEP / fadeSpan)
        }
        val sets = ArrayList<Stage.Flights>(2)
        if (moves) {
            // The camera is where the two skies say, between them.
            val bearing = a.sky.bearing + half(b.sky.bearing - a.sky.bearing) * f
            sets += flights(ribbons, now(), b, doubleArrayOf(cosD(bearing), sinD(bearing)), 1.0, true)
        } else {
            // A still picture has the trails of its own moment, and they fade with it.
            if (f < 1) sets += flights(ribbonsBefore, a.t, a, a.sky.turn, 1 - f, false)
            sets += flights(ribbons, b.t, b, b.sky.turn, f, false)
        }
        stage.show(width, height, old, fresh, f.toFloat(), sets, panes(), fall(b.sky, moves, now()), timed)
        dirty = false
    }

    private fun panes() = glass.filter { it.solid > 0 }.map { Stage.Pane(it.x, height - it.y - it.height, it.width, it.height, it.radius, it.solid) }

    private fun fall(sky: Sky, moving: Boolean, t: Double): Fall? {
        val across = Camera.toCamera(sky.wind[0], sky.wind[1], sky.turn)[0]
        return sky.falls.at(if (sky.falls == Falling.SNOW) sky.snow else sky.rain, -clamp(across / 0.008, -1.0, 1.0) * 0.36, moving, t, height)
    }

    /** What the tiny copy of a finished sky says about the picture: the lower third, and the two places where words stand on it. */
    private fun read(tiny: ByteBuffer, from: Painted): Look {
        val sum = DoubleArray(3)
        val name = Range(0.03, 0.2, 0.02, 0.12)
        val time = Range(0.0, 0.36, 0.77, 0.95)
        for (row in 0 until Stage.TINY_HEIGHT) for (column in 0 until Stage.TINY_WIDTH) {
            val i = (row * Stage.TINY_WIDTH + column) * 4
            val r = (tiny[i].toInt() and 255) / 255.0
            val g = (tiny[i + 1].toInt() and 255) / 255.0
            val b = (tiny[i + 2].toInt() and 255) / 255.0
            val x = (column + 0.5) / Stage.TINY_WIDTH
            // The copy's first row is the foot of the picture.
            val y = 1 - (row + 0.5) / Stage.TINY_HEIGHT
            if (y > 2 / 3.0) {
                sum[0] += r
                sum[1] += g
                sum[2] += b
            }
            val l = Look.luma(r, g, b)
            name.look(x, y, l)
            time.look(x, y, l)
        }
        val ground = DoubleArray(3) { sum[it] / (Stage.TINY_WIDTH * Stage.TINY_HEIGHT / 3) }
        return Look(Look.luma(ground), ground, from.colours.sky[4], from.sky.sunHeight, name.place(), time.place())
    }

    private class Range(val left: Double, val right: Double, val top: Double, val bottom: Double) {
        private var least = 1.0
        private var most = 0.0
        private var sum = 0.0
        private var count = 0

        fun look(x: Double, y: Double, l: Double) {
            if (x < left || x > right || y < top || y > bottom) return
            least = min(least, l)
            most = max(most, l)
            sum += l
            count++
        }

        fun place() = Look.Place(least, most, sum / count)
    }

    // ------------------------------------------------------------------ the sky of a moment

    /**
     * How far the wind has carried each kind of cloud, in the measure of the noise it is made of. While the scene runs
     * the clouds move on from where they were, so a change of wind turns them and does not throw them across the sky.
     */
    private fun drifted(t: Double, at: Sky, grain: Double) {
        val farEast = at.stream[0] * 0.5
        val farNorth = at.stream[1] * 0.5
        val across = Camera.toCamera(at.wind[0], at.wind[1], at.turn)
        val step = driftAt?.let { t - it } ?: Double.POSITIVE_INFINITY
        val anew = step < 0 || step > 120
        fun carry(kind: String, x: Double, y: Double, around: Double) {
            val was = drifts[kind]
            drifts[kind] = if (anew || was == null) Drift((x * t).mod(around), (y * t).mod(around), around)
            else Drift((was.x + x * step).mod(around), (was.y + y * step).mod(around), around)
        }
        // Each starts again from nought after as far as brings its noise round to where it was.
        carry("low", -at.wind[0] * grain, -at.wind[1] * grain, 32.0)
        // Thin cloud is combed along one direction: its noise is turned and stretched, and so is its drift.
        carry("high", -(0.92 * farEast + 0.39 * farNorth) * 0.34, -(-0.39 * farEast + 0.92 * farNorth) * 1.25, 5120.0)
        carry("closed", -at.wind[0] * 0.42, -at.wind[1] * 0.42, 2560.0)
        carry("veil", -across[0] * 0.6, -across[1] * 0.6, 256.0)
        driftAt = t
    }

    /** A change of the face's glass while the scene runs is followed no faster than the camera may turn. */
    private fun held(t: Double): Double {
        val to = wanted ?: Sky.gap(width / height.toDouble())
        val from = hold
        hold = if (from == null || t < holdAt) to else from + clamp(to - from, -0.0003 * (t - holdAt), 0.0003 * (t - holdAt))
        holdAt = t
        return hold!!
    }

    /**
     * A new report comes every quarter of an hour, and a sky that took it over at once would change from one second to
     * the next: every cloud a third larger, or a blue sky shut. A sky that moves goes there over a minute and a half.
     */
    private fun eased(at: Sky, t: Double): Sky {
        at.falls = when {
            at.snow > 0.02 -> Falling.SNOW
            at.rain > 0.4 -> Falling.RAIN
            at.rain > 0.02 -> Falling.DRIZZLE
            else -> Falling.NOTHING
        }
        val was = given
        if (was != null && moves && t > was.at && t - was.at < 120) {
            if (world.weather != givenWeather) easing = if (givenWeather != null) was.at + 90 else 0.0
            if (t < easing) {
                val part = (t - was.at) / (easing - was.at)
                at.cover = mix(was.cover, at.cover, part)
                at.closed = mix(was.closed, at.closed, part)
                at.high = mix(was.high, at.high, part)
                at.rain = mix(was.rain, at.rain, part)
                at.snow = mix(was.snow, at.snow, part)
                at.fog = mix(was.fog, at.fog, part)
                at.storm = mix(was.storm, at.storm, part)
                at.wind = doubleArrayOf(mix(was.wind[0], at.wind[0], part), mix(was.wind[1], at.wind[1], part))
                if (at.falls == Falling.NOTHING) at.falls = was.falls
            }
        }
        given = at
        givenWeather = world.weather
        return at
    }

    /** Everything the sky's shader needs for one moment of the scene's clock, and the sky it was worked out from. */
    private fun valuesFor(t: Double, date: Long = ((t + EPOCH) * 1000).toLong()): Painted {
        val aspect = width / height.toDouble()
        val at = Sky.of(world.copy(now = date), aspect, held(t))
        at.at = t
        eased(at, t)
        val c = Colours.of(at)
        val sun = at.sunDir
        val moon = at.moonDir
        val turn = at.turn
        val flatSun = hypot(sun[0], sun[2]).takeIf { it > 0 } ?: 1.0
        // The moon's face is turned so that its lit side looks at the sun.
        val facing = sun[0] * moon[0] + sun[1] * moon[1] + sun[2] * moon[2]
        val lean = DoubleArray(3) { sun[it] - moon[it] * facing }
        val leanLength = sqrt(lean[0] * lean[0] + lean[1] * lean[1] + lean[2] * lean[2]).takeIf { it > 0 } ?: 1.0
        val waxing = if (at.moonPhase < 0.5) 1 else -1
        val moonX = DoubleArray(3) { lean[it] / leanLength * waxing }
        // By day the moon shows only once it has climbed out of the haze, and never beside the sun.
        val moonUp = smooth(-2.5, 0.5, at.moonHeight) * (if (at.moonLit > 0.015) 1 else 0) * (1 - smooth(-4.0, 0.0, at.sunHeight) * (1 - smooth(9.0, 17.0, at.moonHeight)))
        // The clouds are lit by the sun until it is well down, then by the moon if there is one.
        val lamp = if (at.sunHeight > -7) sun else if (at.moonHeight > 0) moon else doubleArrayOf(0.0, 1.0, 0.0)
        // Under a sky that has closed there are no heaps to be seen.
        val cover = at.cover * (1 - smooth(0.4, 0.9, at.closed))
        val grain = 1.95 - 0.5 * cover
        drifted(t, at, grain)
        // A storm is a slow swell of light far off in the cloud ahead, now and then: never a flash, and not at every beat.
        val beat = floor(t / 17)
        fun roll(n: Int): Double {
            val v = sin((beat + 31) * (12.9898 + n * 78.233)) * 43758.5453
            return v - floor(v)
        }
        val swell = if (roll(5) < 0.55) clamp((t - beat * 17 - roll(1) * 11) / 3.4) else 0.0
        val shine = smooth(-1.2, 2.5, at.sunHeight) * (1 - c.closed * 0.92)
        // The sun's disc: white when it is high, then yellow, orange and red on its way down, a little larger and squeezed
        // flat by the air in its last degrees.
        val disc = DISC.indexOfFirst { it[0] >= at.sunHeight }.let { if (it < 0) DISC.size - 1 else it }
        val lower = DISC[max(0, disc - 1)]
        val upper = DISC[disc]
        val between = if (upper === lower) 0.0 else clamp((at.sunHeight - lower[0]) / (upper[0] - lower[0]))
        val squeezed = 0.84 + 0.16 * smooth(0.0, 6.0, at.sunHeight)
        // The sky of the stars, as three directions of the camera's: it is tilted by the latitude and turns with the hour.
        val turned = at.stars[0] * RAD
        val tilted = at.stars[1] * RAD
        val (tc, ts) = turn
        val east = doubleArrayOf(tc, 0.0, ts)
        val south = doubleArrayOf(sin(tilted) * ts, cos(tilted), -sin(tilted) * tc)
        fun along(a: Double, b: Double) = DoubleArray(3) { south[it] * a + east[it] * b }
        val lay = Camera.toWorld(lamp[0], lamp[2], turn)
        val flash = Camera.toWorld((roll(2) - 0.5) * 12, 3.5 + roll(3) * 7, turn)
        fun drift(kind: String) = drifts.getValue(kind)

        val values = Stage.Values().apply {
            put("uTan", Camera.HALF * aspect, Camera.HALF)
            put("uCam", Camera.S, Camera.C)
            put("uTurn", tc, ts)
            putAll("uSky", 3, FloatArray(15) { c.sky[it / 3][it % 3].toFloat() })
            put("uGround", *c.ground)
            put("uGlow", *c.glow)
            put("uGlowLook", c.glowAmount, c.glowHeight, smooth(12.0, 5.0, at.sunHeight) * smooth(-4.0, -1.0, at.sunHeight) * (1 - c.closed), 0.0)
            put("uSunCol", *c.sun)
            put("uSun", sun[0], sun[1], sun[2], shine)
            put("uSunFlat", sun[0] / flatSun, sun[2] / flatSun)
            put("uSunDisc", mix(lower[1], upper[1], between), mix(lower[2], upper[2], between), mix(lower[3], upper[3], between))
            put(
                "uSunLook", SUN_SIZE * (1.4 - 0.4 * smooth(0.0, 8.0, at.sunHeight)), 1 / (squeezed * squeezed) - 1,
                0.3 + 0.7 * smooth(0.0, 10.0, at.sunHeight), smooth(-1.6, -0.4, at.sunHeight) * (1 - c.closed * 0.96),
            )
            put("uMoon", moon[0], moon[1], moon[2], at.moonPhase)
            put("uMoonX", *moonX)
            put("uMoonY", moon[1] * moonX[2] - moon[2] * moonX[1], moon[2] * moonX[0] - moon[0] * moonX[2], moon[0] * moonX[1] - moon[1] * moonX[0])
            put("uMoonLook", MOON_SIZE, moonUp * (1 - c.closed * 0.96) * (1 - 0.45 * c.daylight), if (stage.hasMoon) 1.0 else 0.0, smooth(-7.0, -1.0, at.sunHeight))
            put("uLight", lamp[0], lamp[1], lamp[2], 1.0)
            put("uLightLay", *lay)
            put("uLowLit", *c.lowLit)
            put("uLowShade", *c.lowShade)
            put("uHighLit", *c.highLit)
            put("uHighShade", *c.highShade)
            put("uCloud", cover, at.closed, at.high, 0.0)
            put("uHeap", grain, Noise.strengthFor(0.02 + 0.42 * cover.pow(1.3)), 0.38 + 0.24 * cover, 13.0)
            put("uWet", at.rain, at.snow, at.fog, at.storm)
            put("uDrift", drift("low").x, drift("low").y, drift("high").x, drift("high").y)
            put("uDrift2", drift("closed").x, drift("closed").y, drift("veil").x, drift("veil").y)
            // The clocks start again after periods that bring every noise that reads them back to where it was.
            put("uTime", t % (2550 * PI), t * 0.004 % 2560, t % TRAIL_CLOCK, 3.0)
            put("uNight", c.stars * (1 - c.closed) * (1 - 0.35 * c.moonlight), c.moonlight, c.daylight, c.dark)
            put("uFlash", flash[0], flash[1], at.storm * sin(PI * swell).pow(2) * 0.3 * (0.5 + 0.5 * roll(4)))
            put("uStarX", *along(cos(turned), -sin(turned)))
            put("uStarY", *along(sin(turned), cos(turned)))
            put("uStarZ", -cos(tilted) * ts, sin(tilted), cos(tilted) * tc)
        }
        return Painted(t, at, c, shine, values)
    }

    /** Paints one whole sky in one go and draws it, as it is [t] seconds into the scene's clock: for a picture that can be taken twice. */
    fun paintStill(t: Double): Look {
        started = true
        driftAt = null
        given = null
        hold = null
        val painted = valuesFor(t, world.now)
        val rows = paintedRows(0)
        stage.aim(0, rows * width / height, rows, painted.values)
        stage.paint(0, 0, rows)
        val look = read(stage.finish(0, spread()), painted)
        shown[0] = painted
        stage.show(
            width, height, 0, 0, 1f, listOf(flights(ribbons, t, painted, painted.sky.turn, 1.0, true)), panes(), fall(painted.sky, true, t), true,
        )
        return look
    }

    /** How fine a painted sky is, as a share of the finest, and for how many seconds it serves. */
    private class Rung(val fine: Double, val serves: Double)

    companion object {
        /** The colours of the hour from the foot of the picture to its top, for a device that cannot paint more than that. */
        fun backdrop(world: World): List<DoubleArray> = Colours.of(Sky.of(world, 16.0 / 9)).sky.toList()

        /** The same, as what it is like. */
        fun guess(world: World): Look = Sky.of(world, 16.0 / 9).let { Look.guess(it, Colours.of(it)) }

        /** NASA's map of the near side of the moon (Lunar Reconnaissance Orbiter, public domain), as a JPEG for whoever can read one. */
        fun moonPicture(): ByteArray = Stage.resource("moon.jpg")

        /** The scene's clock counts from the first of January 2026, to keep its numbers small. */
        private const val EPOCH = 1767225600.0
        private const val TRAIL_CLOCK = 102400.0
        private const val MINUTE = 60_000L
        private const val CALM_FADE = 1002.0
        private const val CALM_STEP = 334.0
        private const val FIRST_FADE = 700.0
        private val RUNGS = listOf(Rung(1.0, 1.0), Rung(1.0, 2.0), Rung(0.75, 2.0), Rung(0.75, 3.0), Rung(0.75, 4.0), Rung(0.5, 4.0), Rung(0.5, 8.0))

        /** Rows of a painted sky, at most, on a display of 16 to 9. */
        private const val FINEST = 1080.0

        /** Rows of the first sky after a start, which is there at once. */
        private const val QUICK = 54

        /** Frames a second. Down to 12 nobody sees the difference. */
        private val RATES = intArrayOf(30, 24, 20, 15, 12, 10, 8, 6)

        /** The part of its time that the graphics card may spend on frames, and on painting skies. */
        private const val SHARE = 0.3
        private const val SKY_SHARE = 0.08

        /** The names that software renderers give themselves. */
        private val SOFTWARE = Regex("llvmpipe|softpipe|lavapipe|swiftshader|swrast|software|basic render|android emulator", RegexOption.IGNORE_CASE)

        /** So many measurements in a row in which a frame cost more milliseconds than a moving sky can afford. */
        private const val TRIAL = 5
        private const val DEAR = 25.0

        /** Milliseconds of sky that are painted at a time, for a sky that moves and for a calm one. */
        private const val BUDGET = 10.0
        private const val CALM_BUDGET = 40.0
        private const val REST = 20L
        private const val BANDS = 24

        /** About three times its real size: this is a picture, not a chart. */
        private const val MOON_SIZE = 0.027
        private const val SUN_SIZE = 0.0125

        /** The colour of the sun's disc by its height in degrees. */
        private val DISC = arrayOf(
            doubleArrayOf(-1.0, 1.0, 0.3, 0.14), doubleArrayOf(0.2, 1.0, 0.4, 0.17), doubleArrayOf(1.2, 1.0, 0.6, 0.24), doubleArrayOf(2.4, 1.0, 0.82, 0.44),
            doubleArrayOf(3.6, 1.0, 0.95, 0.72), doubleArrayOf(8.0, 1.0, 0.98, 0.88), doubleArrayOf(16.0, 1.0, 1.0, 0.96),
        )

        /** How far frosted glass blurs, in hundredths of the display's shorter side. */
        private const val GLASS = 3.4
    }
}
