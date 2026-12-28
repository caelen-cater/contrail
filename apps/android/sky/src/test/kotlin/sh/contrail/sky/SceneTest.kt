package sh.contrail.sky

import java.nio.ByteBuffer
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNoException
import org.junit.Test

/** The scene as a display runs it, minutes in seconds. It needs Mesa, and is skipped without. */
class SceneTest {
    private val start = Instant.parse("2026-12-25T22:00:10Z").toEpochMilli()

    /** Runs the scene for [seconds] on a clock of its own, which goes on by as much as the scene wants to wait. Gives the moments at which there was a new picture. */
    private fun run(gl: Gl, seconds: Int, each: (Scene, Double) -> Unit = { _, _ -> }): List<Double> {
        var now = 0.0
        val scene = Scene(gl, { now }, { start + now.toLong() })
        val frames = ArrayList<Double>()
        scene.world(World(0, ZoneId.of("America/Chicago"), 41.88, -87.63, World.Report(2, 40, 14.0, 240.0)))
        scene.size(320, 180)
        scene.face(listOf(Scene.Glass(260f, 90f, 50f, 80f, 6f, 1f)), .52)
        while (now < seconds * 1000) {
            val wait = scene.turn { frames += now }
            // Nobody asks it for anything while it waits, but the test wants to.
            now += wait.coerceIn(1, 1_000)
            each(scene, now)
        }
        return frames
    }

    private fun card(name: String? = null): Gl {
        val mesa = try {
            MesaGl(320, 180)
        } catch (error: Throwable) {
            assumeNoException(error)
            throw error
        }
        return if (name == null) mesa else object : Gl by mesa {
            override val renderer: String = name
        }
    }

    @Test
    fun `a graphics card gets a moving sky`() {
        val looks = ArrayList<Look>()
        val frames = run(card("Mali-G31"), 20) { scene, now -> if (now < 5) scene.onLook = looks::add }
        assertTrue("${frames.size} frames in 20 seconds", frames.size in 200..620)
        assertTrue("no gap of a second: ${frames.zipWithNext { a, b -> b - a }.max()}", frames.zipWithNext { a, b -> b - a }.max() < 250)
        assertTrue("${looks.size} skies", looks.size > 5)
    }

    @Test
    fun `the time of the first stroke stays when the scene begins again`() {
        var now = 0.0
        val slow = object : Gl by card() {
            var reads = 0
            override fun read(width: Int, height: Int, y: Int, into: ByteBuffer) {
                now += if (reads++ == 0) 8_000 else 5
            }
        }
        val scene = Scene(slow, { now }, { now.toLong() })
        scene.size(320, 180)
        scene.turn {}
        scene.size(640, 360)
        scene.turn {}
        assertEquals(8_000.0, scene.firstStroke, 1.0)
    }

    @Test
    fun `a processor draws one picture for every minute`() {
        val frames = run(card(), 200)
        // The first pictures, and then three for each of the three minutes that begin.
        assertTrue("${frames.size} frames: $frames", frames.size in 10..22)
        val late = frames.filter { it > 15_000 }
        assertTrue("something was drawn between two minutes: $late", late.all { (it + 10_000) % 60_000 < 2_000 || (it + 10_000) % 60_000 > 58_000 })
    }

    @Test
    fun `another weather is seen soon, and glass that moves at once`() {
        var told = false
        val looks = ArrayList<Pair<Double, Look>>()
        val frames = run(card(), 40) { scene, now ->
            scene.onLook = { looks += now to it }
            if (now > 20_000 && !told) {
                told = true
                scene.world(World(0, ZoneId.of("America/Chicago"), 41.88, -87.63, World.Report(65, 100, 30.0, 240.0)))
            }
        }
        assertTrue("no new picture after the weather changed", frames.any { it in 20_000.0..24_000.0 })
        assertTrue(looks.last().second.light < looks.first().second.light)
        assertEquals(looks.first().second.sunHeight, looks.last().second.sunHeight, 1.0)
    }
}
