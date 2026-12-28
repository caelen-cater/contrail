package sh.contrail.engine

import kotlin.random.Random
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class WeatherTest {
    private val chicago = Place.of("Chicago", 41.8781, -87.6298, "us")!!
    private val watch = WeatherWatch(Random(1))
    private val sunny = Weather(0, true, 20.0, false, 24.0, 11.0, 5, 12.0, 240)

    @Test
    fun `a place keeps two decimals and no more`() {
        assertEquals(Place("Chicago", 41.88, -87.63, "US"), chicago)
        assertEquals(-179.5, Place.of("", 0.0, 180.5, null)!!.lon, 0.0)
        assertNull(Place.of("", 91.0, 0.0, null))
        assertEquals(Place("", 41.88, -87.63), WeatherService.coordinates("41.88, -87.63"))
        assertNull(WeatherService.coordinates("Chicago"))
    }

    @Test
    fun `nobody is asked anything before there is a place`() {
        assertNull(watch.deadline)
        assertNull(watch.tick(0))
        watch.set(0, WeatherWatch.Subject(chicago, true))
        assertNotNull(watch.tick(0))
        assertNull("one question at a time", watch.tick(1))
    }

    @Test
    fun `an answer is good for a quarter of an hour, and worth nothing after two`() {
        watch.set(0, WeatherWatch.Subject(chicago, false))
        val question = watch.tick(0)!!
        watch.answered(100, question.round, sunny)
        assertEquals(sunny, watch.now(100))
        assertNull(watch.tick(15 * 60_000L))
        assertNotNull(watch.tick(19 * 60_000L))
        assertEquals(sunny, watch.now(119 * 60_000L))
        assertNull(watch.now(121 * 60_000L))
    }

    @Test
    fun `another unit asks nobody, and another place forgets the weather`() {
        watch.set(0, WeatherWatch.Subject(chicago, false))
        watch.answered(0, watch.tick(0)!!.round, sunny)
        watch.set(10, WeatherWatch.Subject(chicago, true))
        assertEquals(68.0, watch.now(10)!!.temp, 0.0)
        assertNull(watch.tick(10))
        watch.set(20, WeatherWatch.Subject(chicago.copy(lat = 45.75), true))
        assertNull(watch.now(20))
        assertNotNull(watch.tick(20))
    }

    @Test
    fun `after a failure it waits longer and longer`() {
        watch.set(0, WeatherWatch.Subject(chicago, false))
        var now = 0L
        val waits = List(6) {
            watch.failed(now, watch.tick(now)!!.round, WeatherProblem.SILENT)
            val wait = watch.deadline!! - now
            now += wait
            wait / 60_000.0
        }
        // Each is longer by up to a tenth, so that the displays of the world do not all ask at once.
        for ((wait, least) in waits.zip(listOf(1, 2, 4, 8, 16, 30))) assertEquals(least * 1.05, wait, least * 0.05 + 1e-9)
    }

    @Test
    fun `the answers of the service are read`() {
        val answer = """{"current":{"time":"2026-12-25T16:00","temperature_2m":-3.1,"weather_code":71,"is_day":1,"cloud_cover":98,
            |"wind_speed_10m":14.2,"wind_direction_10m":351},"daily":{"temperature_2m_max":[0.4],"temperature_2m_min":[-7.9]}}""".trimMargin()
        assertEquals(Weather(71, true, -3.1, false, 0.4, -7.9, 98, 14.2, 351), WeatherService.read(Json.parseToJsonElement(answer).jsonObject, false))
        assertNull(WeatherService.read(Json.parseToJsonElement("""{"error":true}""").jsonObject, false))
        val towns = WeatherService.towns(
            Json.parseToJsonElement("""{"results":[{"name":"Paris","latitude":48.85341,"longitude":2.3488,"country_code":"FR","country":"France","admin1":"Île-de-France"}]}""").jsonObject,
        )
        assertEquals("Île-de-France, France", towns.single().whereabouts)
        assertEquals(Place("Paris", 48.85, 2.35, "FR"), towns.single().place)
    }
}
