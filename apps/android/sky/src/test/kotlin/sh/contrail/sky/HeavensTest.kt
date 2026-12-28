package sh.contrail.sky

import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HeavensTest {
    private val chicago = Heavens.real(41.88, -87.63)

    private fun at(text: String) = ZonedDateTime.parse(text).toEpochSecond().toDouble()

    @Test
    fun `the sun rises and sets when it does`() {
        // The times of the United States Naval Observatory for Chicago on 25 December 2026, at the edge of the disc.
        assertEquals(-0.83, chicago.sun(at("2026-12-25T07:16:00-06:00")).height, 0.3)
        assertEquals(-0.83, chicago.sun(at("2026-12-25T16:24:00-06:00")).height, 0.3)
        assertTrue(chicago.sun(at("2026-12-25T11:50:00-06:00")).height > 24)
        assertTrue(chicago.sun(at("2026-12-25T00:00:00-06:00")).height < -60)
    }

    @Test
    fun `the moon is full when it is`() {
        // Full on 24 December 2026 at 01:28 UTC.
        val days = at("2026-12-24T01:28:00Z") / 86_400 - 10957.5
        assertEquals(0.5, Heavens.phase(days), 0.01)
    }

    @Test
    fun `the camera never turns fast enough to be seen`() {
        for ((lat, lon) in listOf(41.88 to -87.63, 60.17 to 24.94, -33.87 to 151.21, 1.35 to 103.8, 78.2 to 15.6)) {
            val sky = Heavens.real(lat, lon)
            val start = at("2026-06-01T00:00:00Z")
            var last = sky.cameraBearing(start, 4.0)
            for (minute in 1..3 * 1440) {
                val next = sky.cameraBearing(start + minute * 60, 4.0)
                assertTrue("at $lat, $lon in minute $minute", abs(half(next - last)) < 60 * 0.045)
                last = next
            }
        }
    }

    @Test
    fun `a zone stands for a place`() {
        val day = ZonedDateTime.parse("2026-12-25T12:00:00Z").toLocalDate()
        assertEquals(42.0 to -88.0, Zones.placeOf(ZoneId.of("America/Chicago"), day))
        assertEquals(38.0 to -105.0, Zones.placeOf(ZoneId.of("America/Boise"), day))
        assertEquals(40.0 to 0.0, Zones.placeOf(ZoneId.of("UTC"), day))
    }
}
