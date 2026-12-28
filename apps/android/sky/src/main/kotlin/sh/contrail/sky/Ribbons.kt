package sh.contrail.sky

import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * From flights to what is drawn: each trail becomes a ribbon of corners that follows its line across the layer, wide
 * enough for everything the trail shader paints inside it, and each aircraft a few soft dots. All of it is worked out
 * again for every frame, at the size of the display, so a trail is as sharp as the display is and an aircraft never
 * leaves its own trail behind. Nothing is made anew for a frame: the numbers go into lists that are kept.
 *
 * This is `ribbons.js` of the receiver for Linux.
 */
internal class Ribbons {
    /** The picture to lay out, and its light. */
    class Light(
        /** The colour of what is far up, used at night, when it is the moon's. */
        val lit: DoubleArray,
        /** The colour the sun adds near itself, already as strong as it shines. */
        val sun: DoubleArray,
        val sunDir: DoubleArray,
        /** A colour darker than the sky overhead. */
        val dark: DoubleArray,
        /** How much of a trail shows, 0 to 1. */
        val seen: Double,
        /** The scene's clock. */
        val t: Double,
        /** Whether lights blink. */
        val moving: Boolean,
    )

    var corners = FloatArray(TRAIL_FLOATS * 512)
        private set
    var cornerCount = 0
        private set

    /** Triples of the first corner, the count and the mark of each run. */
    var runs = DoubleArray(3 * 32)
        private set
    var runCount = 0
        private set
    var quads = FloatArray(DOT_FLOATS * 6 * 24)
        private set
    var dotCount = 0
        private set

    // The picture that is being laid out, and where the place last asked for is.
    private var w = 0.0
    private var h = 0.0
    private var focal = 0.0
    private var turnCos = 1.0
    private var turnSin = 0.0
    private var across = 0.0
    private var away = 0.0
    private var depth = 0.0
    private var x = 0.0
    private var y = 0.0

    /** Finds a place on the layer for the camera and in the picture. False when it is behind the camera. */
    private fun locate(east: Double, north: Double): Boolean {
        across = east * turnCos - north * turnSin
        away = east * turnSin + north * turnCos
        depth = S + away * C
        if (depth < 0.03) return false
        x = w / 2 + across / depth * focal
        y = h / 2 - (C - away * S) / depth * focal
        return true
    }

    /** How many pixels one unit of the layer covers at the place last found, along a direction on the layer. */
    private fun pixelsAlong(east: Double, north: Double): Double {
        val dx = east * turnCos - north * turnSin
        val dz = east * turnSin + north * turnCos
        val slant = dx * depth - across * C * dz
        return focal * sqrt(slant * slant + dz * dz) / (depth * depth)
    }

    // The ages between which a trail, taken as a straight line, is in or near the picture.
    private var youngest = 0.0
    private var oldest = 0.0

    /** Each edge of the picture is a line on the layer too, so each says "older than this" or "younger than that". */
    private fun between(least: Double, most: Double, trail: Traffic.Trail, margin: Double) {
        val across = trail.headEast * turnCos - trail.headNorth * turnSin
        val away = trail.headEast * turnSin + trail.headNorth * turnCos
        val acrossPerAge = -trail.pace * (trail.axisEast * turnCos - trail.axisNorth * turnSin)
        val awayPerAge = -trail.pace * (trail.axisEast * turnSin + trail.axisNorth * turnCos)
        val depth = S + away * C
        val depthPerAge = awayPerAge * C
        val up = (C - away * S) * focal
        val upPerAge = -awayPerAge * S * focal
        val wide = w / 2 + margin
        val tall = h / 2 + margin
        youngest = least
        oldest = most
        fun edge(now: Double, perSecond: Double) {
            if (perSecond > 1e-12) youngest = max(youngest, -now / perSecond)
            else if (perSecond < -1e-12) oldest = min(oldest, -now / perSecond)
            else if (now < 0) oldest = -1.0
        }
        edge(depth - 0.03, depthPerAge)
        edge(across * focal + wide * depth, acrossPerAge * focal + wide * depthPerAge)
        edge(wide * depth - across * focal, wide * depthPerAge - acrossPerAge * focal)
        edge(tall * depth - up, tall * depthPerAge - upPerAge)
        edge(tall * depth + up, tall * depthPerAge + upPerAge)
    }

    // The parts of one trail before they are drawn: age, east, north, and whether the part is near enough to the
    // picture to be worth corners (0: behind the camera, 1: far outside, 2: in or near it).
    private var nodes = DoubleArray(NODE * 256)

    private fun note(count: Int, trail: Traffic.Trail, age: Double, bend: Double, seed: Int, margin: Double): Int {
        if ((count + 1) * NODE > nodes.size) nodes = nodes.copyOf(nodes.size * 2)
        // Every part of a trail drifts with the air it was left in, and no two stretches of air drift quite alike: the
        // longer ago, the further from the line.
        val left = trail.age - age
        val off = age * bend * (0.7 * wander(left / 190, seed) + 0.38 * wander(left / 61, seed + 7919))
        val east = trail.headEast - trail.axisEast * trail.pace * age + trail.axisNorth * off
        val north = trail.headNorth - trail.axisNorth * trail.pace * age - trail.axisEast * off
        val at = count * NODE
        nodes[at] = age
        nodes[at + 1] = east
        nodes[at + 2] = north
        nodes[at + 3] = if (!locate(east, north)) 0.0 else if (x > -margin && x < w + margin && y > -margin && y < h + margin) 2.0 else 1.0
        return count + 1
    }

    // The light of the sun where a trail is: red, green, blue, and how much of it still arrives.
    private var red = 0.0
    private var green = 0.0
    private var blue = 0.0
    private var share = 0.0

    private fun sunlightAt(height: Double) {
        var i = 5
        while (i < SUNLIGHT.size - 5 && SUNLIGHT[i] < height) i += 5
        val t = clamp((height - SUNLIGHT[i - 5]) / (SUNLIGHT[i] - SUNLIGHT[i - 5]))
        red = mix(SUNLIGHT[i - 4], SUNLIGHT[i + 1], t)
        green = mix(SUNLIGHT[i - 3], SUNLIGHT[i + 2], t)
        blue = mix(SUNLIGHT[i - 2], SUNLIGHT[i + 3], t)
        share = mix(SUNLIGHT[i - 1], SUNLIGHT[i + 4], t)
    }

    /**
     * Lays out a picture of [width] by [height] pixels. [turn] is the cosine and sine of the camera's bearing.
     */
    fun lay(traffic: Traffic, width: Int, height: Int, turn: DoubleArray, light: Light) {
        w = width.toDouble()
        h = height.toDouble()
        val vmin = min(w, h) / 100
        val margin = NEAR * max(w, h)
        focal = h / (2 * Camera.HALF)
        turnCos = turn[0]
        turnSin = turn[1]
        val sunDir = light.sunDir
        val sunHeight = asin(clamp(sunDir[1], -1.0, 1.0)) / RAD
        val flat = sqrt(sunDir[0] * sunDir[0] + sunDir[2] * sunDir[2]).takeIf { it > 0 } ?: 1.0
        val sunAcross = sunDir[0] / flat
        val sunAway = sunDir[2] / flat
        // What lights a trail the sun no longer reaches: the sky itself, so a slate a little lighter and greyer than
        // the sky behind it, and in the night whatever the palette says the moon gives.
        val dim = light.dark
        val grey = 0.2126 * dim[0] + 0.7152 * dim[1] + 0.0722 * dim[2]
        val dusk = smooth(-14.0, -9.0, sunHeight)
        val restRed = mix(light.lit[0], mix(dim[0], grey, 0.45) * 2 + 0.085, dusk)
        val restGreen = mix(light.lit[1], mix(dim[1], grey, 0.45) * 2 + 0.085, dusk)
        val restBlue = mix(light.lit[2], mix(dim[2], grey, 0.45) * 2 + 0.085, dusk)

        cornerCount = 0
        runCount = 0
        for (n in 0 until traffic.trailCount) {
            val trail = traffic.trail(n)
            val most = min(trail.age, trail.life * GONE)
            val seed = floor(trail.mark * 8191).toInt()
            val bend = SWING * trail.spread * (0.55 + 0.9 * (trail.mark * 13 % 1))
            // Far away an aircraft crosses few pixels a second, and the gap and the two lines behind it would be too
            // short to see: there they are drawn as if the air took longer over them.
            val slow = if (locate(trail.headEast, trail.headNorth)) {
                clamp(CLEAR * vmin / (GAP_ENDS * trail.pace * pixelsAlong(trail.axisEast, trail.axisNorth)), 1.0, 12.0)
            } else {
                1.0
            }
            // Only the stretch of it that is in or near the picture is laid out: an old trail is mostly somewhere else.
            between(0.9 * slow, most, trail, margin)
            val first = youngest - STEP
            val last = oldest + STEP
            val young = min(most, YOUNG * slow)
            var count = 0
            if (first <= last) {
                var age = 0.9 * slow
                while (age < young && age <= last) {
                    if (age >= first) count = note(count, trail, age, bend, seed, margin)
                    age = age * 1.14 + 0.3 * slow
                }
                var step = floor((trail.age - max(young, first)) / STEP).toInt()
                while (step >= 0) {
                    val old = trail.age - step * STEP
                    if (old >= most || old > last) break
                    if (old > young) count = note(count, trail, old, bend, seed, margin)
                    step--
                }
                if (most <= last) count = note(count, trail, most, bend, seed, margin)
            }

            val tilt = if (trail.mark * 7 % 1 < 0.5) -0.6 else 0.6
            val mark = floor(trail.mark) + 200 * clamp((trail.pace / LENGTH * 80).roundToInt().toDouble(), 8.0, 240.0) + clamp(trail.life / 1024, 0.002, 0.998)
            var begun = cornerCount
            for (i in 0..count) {
                val at = i * NODE
                // A part gets corners when it or one of its neighbours is in or near the picture.
                val wanted = i < count && nodes[at + 3] > 0 &&
                    (nodes[at + 3] > 1 || (i > 0 && nodes[at - NODE + 3] > 1) || (i < count - 1 && nodes[at + NODE + 3] > 1))
                if (!wanted) {
                    if (cornerCount - begun >= 4) {
                        if ((runCount + 1) * 3 > runs.size) runs = runs.copyOf(runs.size * 2)
                        runs[runCount * 3] = begun.toDouble()
                        runs[runCount * 3 + 1] = (cornerCount - begun).toDouble()
                        runs[runCount * 3 + 2] = mark
                        runCount++
                    } else {
                        cornerCount = begun
                    }
                    begun = cornerCount
                    continue
                }
                val age = nodes[at]
                val east = nodes[at + 1]
                val north = nodes[at + 2]
                // Which way the trail runs here, from its neighbours, and so which way is across it.
                val before = if (i > 0 && nodes[at - NODE + 3] > 0) at - NODE else at
                val after = if (i < count - 1 && nodes[at + NODE + 3] > 0) at + NODE else at
                var runEast = nodes[after + 1] - nodes[before + 1]
                var runNorth = nodes[after + 2] - nodes[before + 2]
                val length = sqrt(runEast * runEast + runNorth * runNorth)
                if (length > 1e-9) {
                    runEast /= length
                    runNorth /= length
                } else {
                    runEast = -trail.axisEast
                    runNorth = -trail.axisNorth
                }
                val sideEast = -runNorth
                val sideNorth = runEast
                locate(east, north)
                val per = pixelsAlong(sideEast, sideNorth)
                val far = sqrt(across * across + 1 + away * away)
                val up = 1 / far
                val wide = 0.0011 + GROW * trail.spread * age * age / (age + 60)
                val fresh = 1 - smooth(MERGE_BEGINS, MERGE_ENDS, age / slow)
                val old = smooth(OLD_BEGINS, OLD_ENDS, age)
                // A trail that goes while it is still a line gets finer towards its end.
                val taper = 1 - 0.55 * smooth(trail.life * 0.4, trail.life, age) * (1 - old)
                val natural = mix(max(wide * per, vmin * mix(FAR_LINE, LINE, smooth(0.1, 0.42, up))), max(0.0011 * per, FINE * vmin), fresh) * taper
                // Never finer than the display can draw: a line of less than a pixel would flicker as it moves, so it is fainter instead.
                val thick = max(natural, PIXEL)
                val gap = max(0.0032 * per, APART * vmin) * fresh
                val strength = 3.2 * (0.0013 / wide).pow(0.56) * smooth(GAP_BEGINS, GAP_ENDS, age / slow) *
                    (1 - smooth(trail.life * 0.7, trail.life * GONE, age)) * smooth(0.012, 0.15, up) * light.seen * natural / thick
                // The side it is drawn out to: the one the wind below carries its falling ice to, and the one towards
                // the horizon, because what has fallen out of a trail is seen below it. A trail that runs straight away
                // from the viewer has neither, and would be the same on both sides all along: it takes a side of its own.
                val out = sqrt(across * across + away * away).takeIf { it > 0 } ?: 1.0
                val outEast = (across * turnCos + away * turnSin) / out + 0.7 * trail.leeEast
                val outNorth = (away * turnCos - across * turnSin) / out + 0.7 * trail.leeNorth
                val outLength = sqrt(outEast * outEast + outNorth * outNorth).takeIf { it > 0 } ?: 1.0
                val lean = clamp(1.8 * (sideEast * outEast + sideNorth * outNorth) / outLength + tilt, -1.0, 1.0)
                val drawn = abs(lean) * old
                // Its light: the sun as it stands where this part of the trail is, or what is left when it is gone, and more near the sun.
                sunlightAt(sunHeight + TERMINATOR * (across * sunAcross + away * sunAway))
                val glow = exp(-sqrt(max(0.0, 2 - 2 * (across * sunDir[0] + sunDir[1] + away * sunDir[2]) / far)) * 3.4) * 0.3
                val r = (mix(restRed, red, share) + light.sun[0] * glow).toFloat()
                val g = (mix(restGreen, green, share) + light.sun[1] * glow).toFloat()
                val b = (mix(restBlue, blue, share) + light.sun[2] * glow).toFloat()
                // The grain of a trail is laid out in lengths of the air, along it and across: the shader is told how wide
                // the trail is in that measure, and how many pixels the measure comes to where it is seen most slanted.
                val broad = thick / per / LENGTH
                val pixels = LENGTH * min(per, pixelsAlong(runEast, runNorth))

                if ((cornerCount + 2) * TRAIL_FLOATS > corners.size) corners = corners.copyOf(corners.size * 2)
                for (way in SIDES) {
                    val reach = ((mix(EDGE_YOUNG, EDGE_OLD, old) * (if (way * lean > 0) 1 + LEE * drawn else 1 - 0.2 * drawn) + STRAY * old) * thick + gap + 1.5) * way
                    var to = cornerCount++ * TRAIL_FLOATS
                    corners[to++] = (east + sideEast * reach / per).toFloat()
                    corners[to++] = (north + sideNorth * reach / per).toFloat()
                    corners[to++] = (reach / thick).toFloat()
                    corners[to++] = (gap / thick).toFloat()
                    corners[to++] = lean.toFloat()
                    corners[to++] = broad.toFloat()
                    corners[to++] = age.toFloat()
                    corners[to++] = strength.toFloat()
                    corners[to++] = pixels.toFloat()
                    corners[to++] = r
                    corners[to++] = g
                    corners[to] = b
                }
            }
        }

        // The aircraft: a few pixels, long the way it flies and with wings swept back. By day pale, with a glint of sun
        // on it. When the sun has left it, dark against a sky that is still light, and then only its lights: a steady
        // one and a white one that flashes about once a second.
        dotCount = 0
        for (n in 0 until traffic.craftCount) {
            val craft = traffic.craft(n)
            if (!locate(craft.east, craft.north) || x < -0.03 * w || x > 1.03 * w || y < -0.05 * h) continue
            val x = x
            val y = y
            val seen = smooth(0.93, 0.8, y / h) * light.seen
            if (seen <= 0) continue
            val near = clamp(2.1 / sqrt(across * across + 1 + away * away), 0.3, 1.5)
            val long = max(2.6, 0.0075 * pixelsAlong(craft.headingEast, craft.headingNorth))
            val span = max(2.2, 0.0062 * pixelsAlong(-craft.headingNorth, craft.headingEast))
            sunlightAt(sunHeight + TERMINATOR * (across * sunAcross + away * sunAway))
            val day = share * smooth(-9.0, -4.0, sunHeight)
            // Which way it points in the picture.
            var ux = 1.0
            var uy = 0.0
            if (locate(craft.east + craft.headingEast * 0.02, craft.north + craft.headingNorth * 0.02)) {
                val dx = this.x - x
                val dy = this.y - y
                val d = sqrt(dx * dx + dy * dy)
                if (d > 1e-6) {
                    ux = dx / d
                    uy = dy / d
                }
            }
            val solid = (0.6 + 0.4 * day) * seen
            val fine = max(0.95, 0.075 * vmin * near)
            val bodyRed = mix(dim[0], 0.5 + 0.5 * red, day) * solid
            val bodyGreen = mix(dim[1], 0.5 + 0.5 * green, day) * solid
            val bodyBlue = mix(dim[2], 0.5 + 0.5 * blue, day) * solid
            dot(x, y, ux, uy, long, fine, bodyRed, bodyGreen, bodyBlue, solid)
            for (wing in SIDES) {
                val wx = -uy * wing * 0.88 - ux * 0.47
                val wy = ux * wing * 0.88 - uy * 0.47
                dot(x - ux * long * 0.1 + wx * span * 0.5, y - uy * long * 0.1 + wy * span * 0.5, wx, wy, span * 0.56, fine * 0.9, bodyRed, bodyGreen, bodyBlue, solid)
            }
            if (day > 0.02) {
                val glint = 0.85 * day * seen
                val r = max(1.8, 0.2 * vmin * near)
                dot(x + ux * long * 0.2, y + uy * long * 0.2, 1.0, 0.0, r, r, red * glint, green * glint, blue * glint, 0.0)
            }
            val night = (1 - smooth(-7.5, -4.0, sunHeight)) * seen
            if (night > 0.03) {
                val steady = 0.62 * night
                val r = max(1.6, 0.24 * vmin * near)
                dot(x, y, 1.0, 0.0, r, r, steady, 0.9 * steady, 0.74 * steady, 0.0)
                if (light.moving) {
                    val beat = (light.t / FLASH + craft.beat) % 1 * FLASH
                    val flash = (if (beat < 0.1) 1.0 else max(0.0, 1 - (beat - 0.1) / 0.24).pow(2)) * night
                    val wide = max(2.4, 0.5 * vmin * near)
                    if (flash > 0.02) dot(x, y, 1.0, 0.0, wide, wide, 0.95 * flash, 0.97 * flash, flash, 0.0)
                }
            }
        }
    }

    /** A dot: a soft ellipse about (x, y), [long] pixels each way along (ux, uy) and [wide] each way across it. A dot that is not solid at all is a light, and adds. */
    private fun dot(x: Double, y: Double, ux: Double, uy: Double, long: Double, wide: Double, red: Double, green: Double, blue: Double, solid: Double) {
        if ((dotCount + 6) * DOT_FLOATS > quads.size) quads = quads.copyOf(quads.size * 2)
        var at = dotCount * DOT_FLOATS
        for (corner in 0 until 6) {
            val a = if (corner == 0 || corner == 2 || corner == 5) -1 else 1
            val b = if (corner < 2 || corner == 3) -1 else 1
            quads[at++] = (x + ux * long * a - uy * wide * b).toFloat()
            quads[at++] = (y + uy * long * a + ux * wide * b).toFloat()
            quads[at++] = a.toFloat()
            quads[at++] = b.toFloat()
            quads[at++] = 0f
            quads[at++] = red.toFloat()
            quads[at++] = green.toFloat()
            quads[at++] = blue.toFloat()
            quads[at++] = solid.toFloat()
        }
        dotCount += 6
    }

    companion object {
        /** Per corner: place (2), how far from the middle and half the gap between the two young lines, the lean, the width (4), age, strength, pixels to a length (3), light (3). */
        const val TRAIL_FLOATS = 12

        /** Per corner: where it is (2), where in the dot it is (2), nothing, ink (4). */
        const val DOT_FLOATS = 9

        private val S = Camera.S
        private val C = Camera.C
        private val SIDES = intArrayOf(-1, 1)
        private const val NODE = 4

        // How a trail is drawn, in hundredths of the shorter side of the display where it says "vmin".

        /** Least width of a trail overhead, so that a fresh one is half a vmin wide and is seen from a sofa. */
        private const val LINE = 0.3

        /** And near the horizon, where trails crowd together and have to be finer. */
        private const val FAR_LINE = 0.13

        /** The two lines close behind the aircraft, one from each wing, and how far each is from the middle. */
        private const val FINE = 0.075
        private const val APART = 0.21

        // Seconds behind the aircraft over which its trail appears: the air needs that long to freeze.
        private const val GAP_BEGINS = 1.2
        private const val GAP_ENDS = 4.6

        // Seconds over which the two lines become one.
        private const val MERGE_BEGINS = 7.0
        private const val MERGE_ENDS = 16.0

        /** The finest line that is drawn, in pixels. */
        private const val PIXEL = 0.7

        /** The gap is never shorter than this in the picture, however far away the aircraft is. */
        private const val CLEAR = 1.6

        /** The share of its time after which nothing of a trail is left. The trail shader counts the same, and the next two. */
        private const val GONE = 0.93
        private const val OLD_BEGINS = 10.0
        private const val OLD_ENDS = 60.0

        /**
         * A trail gets corners close together behind the aircraft, where it changes fast, for this many seconds. After
         * that its corners stay with the air, one for every STEP seconds of the flight, so that a bent trail keeps its
         * bends where they are.
         */
        private const val YOUNG = 22.0
        private const val STEP = 6.0

        /** How fast a trail spreads, in layer units a second once it has begun to. */
        private const val GROW = 0.00023

        /** How much faster or slower than the rest the air of one stretch drifts across the trail. */
        private const val SWING = 0.00023

        // The ribbon reaches this many widths of the line from its middle, young and old, LEE times as far again on the
        // side an old trail is drawn out to, and STRAY more where the trail is old, whose middle strays from its line.
        private const val EDGE_YOUNG = 2.2
        private const val EDGE_OLD = 1.5
        private const val LEE = 1.3
        private const val STRAY = 0.65

        /** The grain of a trail is measured in lengths of this many layer units: what an aircraft flies in a second. */
        private const val LENGTH = 0.02

        /** Degrees the sun stands higher for every layer unit towards it: the far end of a trail is still lit when the near end is not. */
        private const val TERMINATOR = 0.16

        /** Seconds from one flash of an aircraft's light to the next. */
        private const val FLASH = 1.15

        /** Corners are made for what is in the picture and this share of its longer side around it. */
        private const val NEAR = 0.35

        // The light of the sun on a trail by how high the sun stands where the trail is, in degrees. Far up the sun sets
        // later than on the ground, and its last light has come the long way through the air: gold, then salmon, then a
        // dull rose, then none.
        private val SUNLIGHT = doubleArrayOf(
            -9.5, 0.5, 0.24, 0.34, 0.0,
            -8.0, 0.66, 0.31, 0.38, 0.5,
            -6.5, 0.92, 0.41, 0.4, 0.85,
            -5.0, 1.0, 0.5, 0.42, 1.0,
            -3.0, 1.0, 0.58, 0.45, 1.0,
            -1.2, 1.0, 0.65, 0.44, 1.0,
            0.5, 1.0, 0.75, 0.48, 1.0,
            2.5, 1.0, 0.85, 0.58, 1.0,
            5.0, 1.0, 0.93, 0.76, 1.0,
            9.0, 1.0, 0.975, 0.91, 1.0,
            16.0, 1.0, 1.0, 1.0, 1.0,
        )

        /** A number between -1 and 1 for a whole number and a seed. */
        private fun lot(i: Int, seed: Int): Double {
            var h = (i xor seed) * -1640531535
            h = h xor (h ushr 15)
            h *= -2048144789
            h = h xor (h ushr 13)
            return h.toUInt().toDouble() / 2147483648.0 - 1
        }

        /** A number between -1 and 1 that wanders smoothly as [x] grows, another for every seed. */
        private fun wander(x: Double, seed: Int): Double {
            val i = floor(x).toInt()
            val f = x - i
            val a = lot(i, seed)
            return a + (lot(i + 1, seed) - a) * f * f * f * (f * (f * 6 - 15) + 10)
        }
    }
}
