package sh.contrail.engine

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt
import kotlin.random.Random
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** What it is like outside. Temperatures are in the unit that the owner reads. */
data class Weather(
    /** The WMO weather code. */
    val code: Int,
    val isDay: Boolean,
    val temp: Double,
    val fahrenheit: Boolean,
    val high: Double?,
    val low: Double?,
    /** Per cent of the sky. */
    val cloud: Int,
    /** km/h. */
    val wind: Double,
    /** Degrees, 270 for a wind from the west. */
    val windFrom: Int,
    val sky: Sky = Sky(),
    /** When it was measured, in milliseconds since 1970. */
    val at: Long? = null,
) {
    /** What only the sky of the home screen wants to know. Any of it may be missing. */
    data class Sky(
        /** Per cent of the sky that is covered up to 3 km, up to 8 km and above. */
        val low: Double? = null,
        val mid: Double? = null,
        val high: Double? = null,
        /** How far one sees, and how deep snow lies, in metres. */
        val sight: Double? = null,
        val depth: Double? = null,
    )

    /** For a sky, which knows only one unit. */
    val celsius get() = if (fahrenheit) (temp - 32) * 5 / 9 else temp

    internal fun inUnit(wanted: Boolean): Weather {
        if (wanted == fahrenheit) return this
        fun turn(degrees: Double) = ((if (wanted) degrees * 9 / 5 + 32 else (degrees - 32) * 5 / 9) * 10).roundToInt() / 10.0
        return copy(temp = turn(temp), high = high?.let(::turn), low = low?.let(::turn), fahrenheit = wanted)
    }
}

/** A town that matches what someone typed. */
data class Town(val place: Place, val region: String?, val country: String?) {
    /** `Illinois, United States` */
    val whereabouts get() = listOfNotNull(region, country).joinToString(", ")
}

enum class WeatherProblem {
    /** No connection, or no answer in time. */
    SILENT,

    /** The service has been asked too often from this network. */
    BUSY,

    /** It answered something that is not the weather. */
    UNREADABLE,
}

/**
 * Decides when to ask for the weather, and what it is in the meantime. Plain state without I/O, as
 * `Watch` in `weather.rs` of the receiver for Linux.
 *
 * A display tells nobody where it is, so nothing is asked until there is a place.
 */
class WeatherWatch(private val random: Random = Random.Default) {
    data class Subject(val place: Place, val fahrenheit: Boolean)

    data class Question(val round: Int, val subject: Subject)

    private var subject: Subject? = null
    private var round = 0
    private var askAt: Long? = null
    private var askedAt: Long? = null
    private var failures = 0
    private var latest: Pair<Long, Weather>? = null

    var problem: WeatherProblem? = null
        private set

    fun set(now: Long, next: Subject?) {
        val old = subject
        if (next == old) return
        subject = next
        round++
        val wasOut = askedAt != null
        askedAt = null
        if (next != null && old != null && old.place.lat == next.place.lat && old.place.lon == next.place.lon) {
            // Only the unit or the name is new, and nobody has to be asked for that.
            latest = latest?.let { (since, weather) -> since to weather.inUnit(next.fahrenheit) }
            if (wasOut) askAt = now
        } else {
            latest = null
            failures = 0
            problem = null
            askAt = next?.let { now }
        }
    }

    val deadline: Long? get() = listOfNotNull(askAt, askedAt?.plus(LOST_AFTER), latest?.first?.plus(KEEP_FOR)).minOrNull()

    fun tick(now: Long): Question? {
        latest = latest?.takeIf { now - it.first < KEEP_FOR }
        if (askedAt?.let { now >= it + LOST_AFTER } == true) failed(now, round, WeatherProblem.SILENT)
        val about = subject ?: return null
        if (askedAt != null || askAt?.let { now >= it } != true) return null
        askAt = null
        askedAt = now
        return Question(round, about)
    }

    fun answered(now: Long, round: Int, weather: Weather) {
        if (askedAt == null || round != this.round) return
        askedAt = null
        problem = null
        failures = 0
        latest = now to weather
        // The displays of the world should not all ask in the same second.
        askAt = now + ASK_EVERY + random.nextLong(SPREAD)
    }

    fun failed(now: Long, round: Int, problem: WeatherProblem) {
        if (askedAt == null || round != this.round) return
        askedAt = null
        if (this.problem != problem) Log.info("no weather: $problem")
        this.problem = problem
        val wait = if (problem == WeatherProblem.BUSY) LONGEST_RETRY else (FIRST_RETRY shl failures.coerceAtMost(8)).coerceAtMost(LONGEST_RETRY)
        failures++
        askAt = now + wait + random.nextLong(wait / 10)
    }

    /** Something has changed that may have been why nothing answered, such as the network. */
    fun tryAgain(now: Long) {
        if (problem != null && askedAt == null && subject != null) askAt = now
    }

    fun now(now: Long): Weather? = latest?.takeIf { now - it.first < KEEP_FOR }?.second

    private companion object {
        /** Open-Meteo has new numbers every 15 minutes. */
        const val ASK_EVERY = 15 * 60_000L
        const val SPREAD = 3 * 60_000L
        const val FIRST_RETRY = 60_000L
        const val LONGEST_RETRY = 30 * 60_000L
        const val KEEP_FOR = 2 * 60 * 60_000L
        const val LOST_AFTER = 60_000L
    }
}

/** Asks Open-Meteo, and tells it a latitude, a longitude and a unit: no name and no ID. */
class WeatherService(client: OkHttpClient) {
    private val client = client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()

    fun ask(subject: WeatherWatch.Subject, done: (Weather?, WeatherProblem?) -> Unit) {
        val url = FORECAST.toHttpUrl().newBuilder()
            .addQueryParameter("latitude", subject.place.lat.toString())
            .addQueryParameter("longitude", subject.place.lon.toString())
            .addQueryParameter("current", "temperature_2m,weather_code,is_day,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,snow_depth,wind_speed_10m,wind_direction_10m")
            .addQueryParameter("daily", "temperature_2m_max,temperature_2m_min")
            .addQueryParameter("timezone", "auto")
            .addQueryParameter("forecast_days", "1")
            .addQueryParameter("timeformat", "unixtime")
            .addQueryParameter("wind_speed_unit", "kmh")
        if (subject.fahrenheit) url.addQueryParameter("temperature_unit", "fahrenheit")
        get(url.build()) { body, problem ->
            val weather = body?.let { read(it, subject.fahrenheit) }
            done(weather, problem ?: WeatherProblem.UNREADABLE.takeIf { weather == null })
        }
    }

    /** At most five towns of this name, in the order the service gives them. Nothing when it did not answer. */
    fun find(name: String, done: (List<Town>?) -> Unit) {
        val wanted = name.trim().take(80)
        coordinates(wanted)?.let { return done(listOf(Town(it, null, null))) }
        // The service answers nothing to a single letter, so it need not be asked.
        if (wanted.length < 2) return done(emptyList())
        val url = LOOKUP.toHttpUrl().newBuilder()
            .addQueryParameter("name", wanted)
            .addQueryParameter("count", "5")
            .addQueryParameter("language", "en")
            .addQueryParameter("format", "json")
        get(url.build()) { body, _ -> done(body?.let(::towns)) }
    }

    private fun get(url: HttpUrl, done: (JsonObject?, WeatherProblem?) -> Unit) {
        client.newCall(Request.Builder().url(url).build()).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = done(null, WeatherProblem.SILENT)

            override fun onResponse(call: Call, response: Response) {
                val body = try {
                    response.use { if (it.code == 200) it.body.string() else null }
                } catch (_: IOException) {
                    return done(null, WeatherProblem.SILENT)
                }
                when {
                    body != null -> {
                        val answer = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull()
                        done(answer, WeatherProblem.UNREADABLE.takeIf { answer == null })
                    }
                    response.code == 429 -> done(null, WeatherProblem.BUSY)
                    response.code >= 500 -> done(null, WeatherProblem.SILENT)
                    else -> done(null, WeatherProblem.UNREADABLE)
                }
            }
        })
    }

    companion object {
        private const val FORECAST = "https://api.open-meteo.com/v1/forecast"
        private const val LOOKUP = "https://geocoding-api.open-meteo.com/v1/search"

        /** Where people read temperatures in Fahrenheit. */
        private val FAHRENHEIT = setOf("US", "LR", "MM", "BS", "BZ", "KY", "PW", "FM", "MH")

        fun readsFahrenheit(choice: UnitChoice, country: String?) = when (choice) {
            UnitChoice.AUTO -> country in FAHRENHEIT
            UnitChoice.CELSIUS -> false
            UnitChoice.FAHRENHEIT -> true
        }

        /** `41.88,-87.63`: a place by its numbers, which needs no looking up. */
        fun coordinates(text: String): Place? {
            val numbers = text.split(',', ';', ' ').filter(String::isNotEmpty).map { it.toDoubleOrNull() ?: return null }
            return if (numbers.size == 2) Place.of("", numbers[0], numbers[1], null) else null
        }

        /** An answer without the weather of this moment is none. One without the day's numbers is fine. */
        internal fun read(answer: JsonObject, fahrenheit: Boolean): Weather? {
            fun now(key: String) = answer["current"].at(key).number()
            fun today(key: String) = (answer["daily"].at(key) as? JsonArray)?.firstOrNull().number()
            return Weather(
                code = now("weather_code")?.toInt()?.takeIf { it in 0..99 } ?: return null,
                isDay = (now("is_day") ?: return null) != 0.0,
                temp = now("temperature_2m") ?: return null,
                fahrenheit = fahrenheit,
                high = today("temperature_2m_max"),
                low = today("temperature_2m_min"),
                cloud = (now("cloud_cover") ?: return null).coerceIn(0.0, 100.0).roundToInt(),
                wind = (now("wind_speed_10m") ?: return null).coerceAtLeast(0.0),
                windFrom = (now("wind_direction_10m") ?: return null).mod(360.0).toInt(),
                sky = Weather.Sky(now("cloud_cover_low"), now("cloud_cover_mid"), now("cloud_cover_high"), now("visibility"), now("snow_depth")),
                at = now("time")?.let { (it * 1000).toLong() },
            )
        }

        internal fun towns(answer: JsonObject): List<Town> = (answer["results"] as? JsonArray).orEmpty().mapNotNull { result ->
            val name = result.at("name").text() ?: return@mapNotNull null
            val lat = result.at("latitude").number() ?: return@mapNotNull null
            val lon = result.at("longitude").number() ?: return@mapNotNull null
            val place = Place.of(name, lat, lon, result.at("country_code").text()) ?: return@mapNotNull null
            Town(place, result.at("admin1").text(), result.at("country").text())
        }.take(5)

        private fun JsonElement?.at(key: String) = (this as? JsonObject)?.get(key)

        private fun JsonElement?.number() = (this as? JsonPrimitive)?.takeIf { it !is JsonNull }?.doubleOrNull?.takeIf(Double::isFinite)

        private fun JsonElement?.text() = (this as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty)
    }
}
