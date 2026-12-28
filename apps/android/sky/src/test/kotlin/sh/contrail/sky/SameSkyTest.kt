package sh.contrail.sky

import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The sky here and the one of the receiver for Linux are the same sky. The numbers on the right were given by its
 * modules (almanac.js, noise.js, palette.js and traffic.js) for the same moment, place and weather.
 */
class SameSkyTest {
    private val aspect = 16.0 / 9
    private val sky = Sky.of(
        World(
            now = Instant.parse("2026-12-25T22:00:00Z").toEpochMilli(), zone = ZoneId.of("America/Chicago"), lat = 41.88, lon = -87.63,
            weather = World.Report(code = 2, cloud = 40, wind = 14.0, windFrom = 240.0),
        ),
        aspect, hold = 0.5,
    ).also { it.at = 100.0 }

    @Test
    fun `chance falls the same way`() {
        val dice = Dice(5)
        assertArrayEquals(doubleArrayOf(0.689774911, 0.772743273, 0.219763010), DoubleArray(3) { dice.roll() }, 1e-9)
    }

    @Test
    fun `the clouds have the same shapes`() {
        fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-1").digest(bytes).joinToString("") { "%02x".format(it) }
        assertEquals("725cf5b9e8b82dc77618fd8d3cacee1f03eff715", hash(Noise.random))
        assertEquals(0.6235294117647059, Noise.strengthFor(0.2), 1e-12)
        assertEquals("ecc002096ac2c83b27af98d10353f0220b89f5a2", hash(Noise.shapes))
    }

    @Test
    fun `the sun, the camera and the wind are where they were`() {
        assertEquals(3.254429799179371, sky.sunHeight, 1e-9)
        assertArrayEquals(doubleArrayOf(0.0, 0.05676997762742417, 0.9983872843942784), sky.sunDir, 1e-9)
        assertEquals(-19.740969325982437, sky.moonHeight, 1e-9)
        assertEquals(234.4820777273618, sky.bearing, 1e-9)
        assertEquals(6263888, sky.spot)
        assertEquals(0.7035773410461843, sky.high, 1e-12)
        assertEquals(0.6708146680984646, sky.damp, 1e-12)
        assertArrayEquals(doubleArrayOf(-0.00012465017039348943, -0.001107727886711221), sky.stream, 1e-12)
        assertArrayEquals(doubleArrayOf(0.0029618068809427796, 0.0017100000000000014), sky.wind, 1e-12)
        assertArrayEquals(doubleArrayOf(336.7960995612666, 41.88), sky.stars, 1e-6)
    }

    @Test
    fun `it has the same colours`() {
        val colours = Colours.of(sky)
        assertArrayEquals(doubleArrayOf(0.9596771440636352, 0.6379777675143675, 0.2849322992528092), colours.sky[0], 1e-9)
        assertArrayEquals(doubleArrayOf(1.0, 0.8218009740283013, 0.580183038694438), colours.lowLit, 1e-9)
        assertArrayEquals(doubleArrayOf(1.0, 0.6836172476641607, 0.2853857997458335), colours.glow, 1e-9)
    }

    @Test
    fun `the same aircraft fly the same way`() {
        val traffic = Traffic().apply { at(100.0, sky, aspect) }
        assertEquals(5, traffic.trailCount)
        assertEquals(2, traffic.craftCount)
        with(traffic.trail(0)) {
            assertArrayEquals(doubleArrayOf(-1.8888445175523212, 1.0782477404569988), doubleArrayOf(headEast, headNorth), 1e-9)
            assertArrayEquals(doubleArrayOf(0.539015525430654, -0.842295828877667), doubleArrayOf(axisEast, axisNorth), 1e-9)
            assertArrayEquals(doubleArrayOf(0.5546510976231499, -0.8320830246468407), doubleArrayOf(leeEast, leeNorth), 1e-9)
            assertEquals(17.319827085843798, age, 1e-7)
            assertEquals(256.7227823190654, life, 1e-9)
            assertEquals(176.93746513687074, mark, 1e-9)
        }
    }
}
