package sh.contrail.sky

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.cos
import kotlin.math.sin

/**
 * The graphics card's side of the scene.
 *
 * Three skies are kept as pictures that are not shown as they are: two finished ones, between which the display fades,
 * and one in the making. A sky is slow to paint, so it is painted a few rows at a time ([paint]). When its last row is
 * done, a small blurred copy is made for the frosted glass and a tiny copy is read back for what the face has to know
 * about the picture ([finish]). [show] then draws a frame: the two skies mixed, the trails and the aircraft over them
 * at the display's own size, and the glass.
 */
internal class Stage(private val gl: Gl) {
    private class Program(val id: Int, private val gl: Gl) {
        private val places = HashMap<String, Int>()

        operator fun get(name: String) = places.getOrPut(name) { gl.uniform(id, name) }
    }

    private class Sheet(val texture: Int, val framebuffer: Int) {
        var width = 0
        var height = 0
    }

    /** The numbers of the sky's shader, by name. `painted.js` of the receiver for Linux says what each one is. */
    class Values {
        val vectors = LinkedHashMap<String, Pair<Int, FloatArray>>()

        fun put(name: String, vararg values: Double) {
            vectors[name] = values.size to FloatArray(values.size) { values[it].toFloat() }
        }

        fun putAll(name: String, size: Int, values: FloatArray) {
            vectors[name] = size to values
        }
    }

    /** Glass, in pixels from the bottom left. */
    class Pane(val left: Float, val bottom: Float, val width: Float, val height: Float, val radius: Float, val solid: Float)

    /** One set of trails and aircraft, as [Ribbons] laid it out. */
    class Flights(val ribbons: Ribbons, val turn: DoubleArray, val t: Double, val shade: DoubleArray)

    private val programs = HashMap<String, Program>()

    private fun program(name: String) = programs.getOrPut(name) {
        val (vertex, attributes) = when (name) {
            "trail" -> "trail.vert" to listOf("aAt", "aLie", "aAir", "aLit")
            "dot" -> "dot.vert" to listOf("aSpot", "aCorner", "aSize", "aInk")
            "pane" -> "pane.vert" to listOf("aAt")
            else -> "whole.vert" to listOf("a")
        }
        Program(gl.program(name, text(vertex), text("$name.frag"), attributes), gl)
    }

    private fun use(name: String): Program = program(name).also { gl.useProgram(it.id) }

    private val whole = gl.buffer().also { gl.fill(it, floats(-1f, -1f, 3f, -1f, -1f, 3f)) }
    private val square = gl.buffer().also { gl.fill(it, floats(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f)) }
    private val trails = gl.buffer()
    private val dots = gl.buffer()
    private var store = floats(*FloatArray(4096))

    private val noise = picture(256, 256, Noise.random, smooth = true, repeating = true)
    private val shape = picture(Noise.SHAPE_WIDTH, Noise.SHAPE_HEIGHT, Noise.shapes, smooth = false, repeating = true)
    private val moon = picture(1, 1, byteArrayOf(-56, -56, -56, -1), smooth = true, repeating = false)
    private val fall = gl.texture()
    private var fallen = Falling.NOTHING

    var hasMoon = false
        private set

    private val skies = List(3) { sheet() }
    private val soft = List(3) { sheet(SOFT_WIDTH, SOFT_HEIGHT) }
    private val small = sheet(SOFT_WIDTH, SOFT_HEIGHT)
    private val side = sheet(SOFT_WIDTH, SOFT_HEIGHT)
    private val tiny = sheet(TINY_WIDTH, TINY_HEIGHT)
    private val pixel = bytes(4)
    private val read = bytes(TINY_WIDTH * TINY_HEIGHT * 4)

    init {
        // The programs that every sky needs are made now, because the first use of one can take a second.
        for (name in listOf("sky", "show", "smaller", "blur", "trail", "dot", "pane")) program(name)
        hold()
    }

    /** The units that always hold the same picture. */
    private fun hold() {
        gl.bindTexture(0, noise)
        gl.bindTexture(1, moon)
    }

    private fun picture(width: Int, height: Int, pixels: ByteArray, smooth: Boolean, repeating: Boolean): Int {
        val it = gl.texture()
        gl.bindTexture(FREE, it)
        gl.image(FREE, width, height, bytes(pixels.size).put(pixels).flip() as ByteBuffer)
        gl.reading(FREE, smooth, repeating)
        return it
    }

    private fun sheet(width: Int = 1, height: Int = 1): Sheet {
        val texture = gl.texture()
        gl.bindTexture(FREE, texture)
        gl.image(FREE, width, height, null)
        gl.reading(FREE, smooth = true, repeating = false)
        return Sheet(texture, gl.framebuffer(texture)).also {
            it.width = width
            it.height = height
        }
    }

    /** The moon's map, as four bytes for each pixel, from the top row down. */
    fun moon(width: Int, height: Int, pixels: ByteBuffer) {
        gl.bindTexture(1, moon)
        gl.image(1, width, height, pixels)
        hasMoon = true
    }

    /** Gives back the memory of the skies. The next one that is begun takes its own. */
    fun empty() {
        for (sky in skies) {
            gl.bindTexture(FREE, sky.texture)
            gl.image(FREE, 1, 1, null)
            sky.width = 1
            sky.height = 1
        }
    }

    /** Begins sky number [slot]. */
    fun aim(slot: Int, width: Int, height: Int, values: Values) {
        val sky = skies[slot]
        if (sky.width != width || sky.height != height) {
            gl.bindTexture(FREE, sky.texture)
            gl.image(FREE, width, height, null)
            sky.width = width
            sky.height = height
        }
        val program = use("sky")
        gl.set(program["uNoise"], 0)
        gl.set(program["uMoonTex"], 1)
        gl.set(program["uShape"], FREE)
        for ((name, value) in values.vectors) gl.set(program[name], value.first, value.second)
        gl.set(program["uRes"], 2, floatArrayOf(width.toFloat(), height.toFloat()))
        gl.set(program["uUnit"], 1, floatArrayOf(height / 720f))
    }

    /** Paints rows of the sky that was begun, counted from the bottom, and waits until they are there. */
    fun paint(slot: Int, from: Int, count: Int) {
        val sky = skies[slot]
        gl.bindFramebuffer(sky.framebuffer)
        gl.viewport(sky.width, sky.height)
        gl.rows(from, count, sky.width)
        use("sky")
        gl.bindTexture(FREE, shape)
        cover()
        // Asking for a pixel back makes the graphics card paint these rows now, and this call last as long as that
        // takes. Otherwise nobody could tell how much this device can do in a frame.
        gl.read(1, 1, from, pixel)
        gl.allRows()
    }

    /**
     * Finishes sky number [slot]: makes its blurred copy, and reads its tiny copy back. Gives the tiny copy, rows from
     * the bottom, four bytes a pixel. [spread] is how far the glass blurs, in pixels of the blurred copy.
     */
    fun finish(slot: Int, spread: Float): ByteBuffer {
        smaller(small, skies[slot])
        smaller(tiny, small)
        gl.read(TINY_WIDTH, TINY_HEIGHT, 0, read)
        blur(side, small, spread / REACH / SOFT_WIDTH, 0f)
        blur(soft[slot], side, 0f, spread / REACH / SOFT_HEIGHT)
        return read
    }

    private fun smaller(to: Sheet, from: Sheet) {
        target(to, from)
        val program = use("smaller")
        gl.set(program["uFrom"], FREE)
        gl.set(program["uStep"], 2, floatArrayOf(1f / to.width / 6, 1f / to.height / 6))
        cover()
    }

    private fun blur(to: Sheet, from: Sheet, x: Float, y: Float) {
        target(to, from)
        val program = use("blur")
        gl.set(program["uFrom"], FREE)
        gl.set(program["uStep"], 2, floatArrayOf(x, y))
        gl.set(program["uSpread"], 1, floatArrayOf(REACH))
        cover()
    }

    private fun target(to: Sheet, from: Sheet) {
        gl.bindFramebuffer(to.framebuffer)
        gl.viewport(to.width, to.height)
        gl.bindTexture(FREE, from.texture)
    }

    private fun cover() {
        gl.corners(whole, intArrayOf(2))
        gl.triangles(0, 3)
    }

    /**
     * Draws a frame of [width] by [height] pixels. [mix] is how far the [fresh] sky has come in over the [old] one.
     * With [timed] it waits until the frame is drawn, so that the caller can tell how long one takes.
     */
    fun show(width: Int, height: Int, old: Int, fresh: Int, mix: Float, flights: List<Flights>, panes: List<Pane>, fall: Fall?, timed: Boolean) {
        gl.bindFramebuffer(0)
        gl.viewport(width, height)
        gl.bindTexture(2, skies[old].texture)
        gl.bindTexture(3, skies[fresh].texture)
        if (fall != null && fallen != fall.kind) {
            val tile = fall.kind.tile()
            gl.bindTexture(FALL, this.fall)
            gl.image(FALL, tile.width, tile.height, bytes(tile.pixels.size).put(tile.pixels).flip() as ByteBuffer)
            gl.reading(FALL, smooth = true, repeating = true)
            fallen = fall.kind
        }
        val base = use(if (fall != null) "wet" else "show")
        gl.set(base["uOld"], 2)
        gl.set(base["uNew"], 3)
        gl.set(base["uMix"], 1, floatArrayOf(mix))
        val size = floatArrayOf(width.toFloat(), height.toFloat())
        if (fall != null) {
            gl.bindTexture(FALL, this.fall)
            gl.set(base["uFall"], FALL)
            gl.set(base["uRes"], 2, size)
            gl.set(base["uLean"], 2, floatArrayOf(cos(fall.lean).toFloat(), sin(fall.lean).toFloat()))
            gl.set(base["uInk"], 3, fall.kind.ink)
            gl.set(base["uSheet"], 4, fall.sheets)
        }
        cover()

        gl.blending(true)
        for (set in flights) {
            val ribbons = set.ribbons
            if (ribbons.runCount > 0) {
                val program = use("trail")
                gl.set(program["uNew"], 3)
                gl.set(program["uNoise"], 0)
                gl.set(program["uShow"], 2, size)
                gl.set(program["uView"], 4, floatArrayOf((height / width.toDouble() / Camera.HALF).toFloat(), (1 / Camera.HALF).toFloat(), Camera.S.toFloat(), Camera.C.toFloat()))
                gl.set(program["uTurn"], 2, floatArrayOf(set.turn[0].toFloat(), set.turn[1].toFloat()))
                gl.set(program["uShade"], 3, FloatArray(3) { set.shade[it].toFloat() })
                gl.fill(trails, stored(ribbons.corners, ribbons.cornerCount * Ribbons.TRAIL_FLOATS))
                gl.corners(trails, TRAIL_LAYOUT)
                for (run in 0 until ribbons.runCount) {
                    gl.set(program["uTrail"], 2, floatArrayOf(set.t.toFloat(), ribbons.runs[run * 3 + 2].toFloat()))
                    gl.strip(ribbons.runs[run * 3].toInt(), ribbons.runs[run * 3 + 1].toInt())
                }
            }
            if (ribbons.dotCount > 0) {
                val program = use("dot")
                gl.set(program["uNew"], 3)
                gl.set(program["uShow"], 2, size)
                gl.set(program["uRes"], 2, size)
                gl.fill(dots, stored(ribbons.quads, ribbons.dotCount * Ribbons.DOT_FLOATS))
                gl.corners(dots, DOT_LAYOUT)
                gl.triangles(0, ribbons.dotCount)
            }
        }
        if (panes.isNotEmpty()) {
            gl.bindTexture(4, soft[old].texture)
            gl.bindTexture(5, soft[fresh].texture)
            val program = use("pane")
            gl.set(program["uOld"], 4)
            gl.set(program["uNew"], 5)
            gl.set(program["uShow"], 3, floatArrayOf(size[0], size[1], mix))
            gl.set(program["uRes"], 2, size)
            gl.corners(square, intArrayOf(2))
            for (pane in panes) {
                gl.set(program["uPane"], 4, floatArrayOf(pane.left, pane.bottom, pane.width, pane.height))
                gl.set(program["uRound"], 2, floatArrayOf(pane.radius, pane.solid))
                gl.strip(0, 4)
            }
        }
        gl.blending(false)
        if (timed) gl.read(1, 1, 0, pixel)
    }

    private fun stored(values: FloatArray, count: Int): FloatBuffer {
        if (store.capacity() < count) store = floats(*FloatArray(count * 2))
        store.clear()
        store.put(values, 0, count).flip()
        return store
    }

    companion object {
        /** The blurred copy of a sky: frosted glass needs no more. */
        const val SOFT_WIDTH = 160
        const val SOFT_HEIGHT = 90

        /** The copy that is read back. */
        const val TINY_WIDTH = 32
        const val TINY_HEIGHT = 18

        /** The blur looks this many times its own width to each side. */
        private const val REACH = 2.2f

        /** The unit that nothing else keeps. */
        private const val FREE = 6
        private const val FALL = 7
        private val TRAIL_LAYOUT = intArrayOf(2, 4, 3, 3)
        private val DOT_LAYOUT = intArrayOf(2, 2, 1, 4)

        fun text(name: String) = resource(name).toString(Charsets.UTF_8)

        /** By its whole path: the class may have another name in the app that people get, and the file has not. */
        fun resource(name: String): ByteArray =
            checkNotNull(Stage::class.java.getResourceAsStream("/sh/contrail/sky/$name")) { "$name is missing" }.use { it.readBytes() }

        fun bytes(size: Int): ByteBuffer = ByteBuffer.allocateDirect(size).order(ByteOrder.nativeOrder())

        fun floats(vararg values: Float): FloatBuffer {
            val buffer = bytes(values.size * 4).asFloatBuffer()
            buffer.put(values).flip()
            return buffer
        }
    }
}
