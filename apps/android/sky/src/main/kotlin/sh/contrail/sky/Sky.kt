package sh.contrail.sky

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.atan
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** What a scene is told about the world. */
data class World(
    /** The date, in milliseconds since 1970. */
    val now: Long,
    val zone: ZoneId = ZoneId.systemDefault(),
    /** Where the display is, once its owner has said. */
    val lat: Double? = null,
    val lon: Double? = null,
    val weather: Report? = null,
    /** Forces the time of day in previews, such as 19.5: an hour of a model day, with the sun up from 6.1 to 18.9. */
    val hour: Double? = null,
) {
    data class Report(
        /** The WMO weather code. */
        val code: Int,
        /** Per cent of the sky that is covered. */
        val cloud: Int,
        /** km/h. */
        val wind: Double,
        /** Degrees, 270 for a wind from the west. */
        val windFrom: Double,
    )
}

/** Everything about the sky of one moment that is not a colour. Directions are the camera's own. */
internal class Sky(
    val sunHeight: Double,
    val sunDir: DoubleArray,
    val rising: Boolean,
    val moonHeight: Double,
    val moonDir: DoubleArray,
    val moonPhase: Double,
    val moonLit: Double,
    val bearing: Double,
    /** Cosine and sine of [bearing]. */
    val turn: DoubleArray,
    /** The bearing the camera will have so many seconds from now, for whatever is laid out ahead of time. */
    val bearingIn: (Double) -> Double,
    /** How far the stars have turned, and the latitude they are seen from. */
    val stars: DoubleArray,
    /** A number for the place, which picks the flights. */
    val spot: Int,
    /** What a thing that is laid out for this sky may be kept under. */
    val key: String,
    /** How much of the sky the heap clouds take. */
    var cover: Double,
    /** 1 under a sky with no gaps. */
    var closed: Double,
    /** Thin cloud far up. */
    var high: Double,
    var rain: Double,
    var snow: Double,
    var fog: Double,
    var storm: Double,
    /** What the low clouds move by, east and north, in layer units a second. */
    var wind: DoubleArray,
    /** And the air at the height where aircraft fly. */
    val stream: DoubleArray,
    /** How long a trail lasts up there. */
    val damp: Double,
) {
    /** The moment of the scene's clock that this sky was worked out for. */
    var at = 0.0
    var falls = Falling.NOTHING

    companion object {
        /**
         * The sky for a moment, in a picture that is [aspect] times as wide as it is high. [hold] is
         * where in its width the low sun and the moon are held, 0 to 1: the gap that the face leaves.
         */
        fun of(world: World, aspect: Double, hold: Double = gap(aspect)): Sky {
            val model = world.hour != null
            val local = ZonedDateTime.ofInstant(Instant.ofEpochMilli(world.now), world.zone)
            val (lat, lon) = if (world.lat != null && world.lon != null) world.lat to world.lon else Zones.placeOf(world.zone, local.toLocalDate())
            val south = lat < 0
            // In a preview the date still decides the phase of the moon, taken at noon so that a picture can be taken twice.
            val moment = if (model) local.toLocalDate().atTime(12, 0).atZone(world.zone).toInstant().toEpochMilli() else world.now
            val n = moment / 86_400_000.0 - 10957.5
            val phase = Heavens.phase(n)
            val heavens = if (model) Heavens.model(south, phase) else Heavens.real(clamp(lat, -89.0, 89.0), lon)
            val s = if (world.hour != null) world.hour.mod(24.0) * 3600 else world.now / 1000.0
            val sun = heavens.sun(s)
            val moon = heavens.moon(s)
            val aside = atan((0.5 - hold) * 2 * Camera.HALF * aspect * Camera.C) / RAD
            val bearing = heavens.cameraBearing(s, aside)
            fun dir(body: Heavens.Body) = Camera.towards((body.bearing - bearing) * RAD, Heavens.lifted(body.height) * RAD)

            val spot = ((lat.roundToInt() + 90) * 40503) xor ((lon.roundToInt() + 180) * 9973)
            val clock = world.now / 86_400_000.0 + local.offset.totalSeconds / 86_400.0
            val day = floor(clock).toInt()
            val into = (clock - day) * 24
            var fair = Fair.of(if (model) 2017 else day, spot)
            // A new day does not change the sky at a stroke: yesterday's weather becomes today's over the first hour.
            if (!model && into < 1) fair = Fair.of(day - 1, spot).towards(fair, smooth(0.0, 1.0, into))

            val report = world.weather
            val code = report?.code ?: -1
            val total = when {
                report == null -> fair.cover
                code <= 3 -> clamp(report.cloud / 100.0)
                else -> 1.0
            }
            val falls = Wet.of(code)
            val closed = if (report != null) max(smooth(0.72, 0.97, total), if (code >= 45) 1.0 else 0.0) else 0.0
            val speed = report?.wind ?: fair.wind
            val from = report?.windFrom ?: fair.from
            // The air up where aircraft fly goes by the day and not by the report: a trail is laid out along that wind
            // from its aircraft to its far end, and a report that turned it would swing every trail in the sky at once.
            val far = fair.from + fair.veer
            val drift = 0.0016 + min(60.0, speed) * 0.00013
            val stream = 0.0011 * fair.jet

            return Sky(
                sunHeight = Heavens.lifted(sun.height),
                sunDir = dir(sun),
                rising = sun.past < 0,
                moonHeight = Heavens.lifted(moon.height),
                moonDir = dir(moon),
                moonPhase = phase,
                moonLit = Heavens.litOf(sun, moon),
                bearing = bearing,
                turn = doubleArrayOf(cosD(bearing), sinD(bearing)),
                bearingIn = if (model) { _ -> bearing } else { seconds -> heavens.cameraBearing(s + seconds, aside) },
                stars = doubleArrayOf(
                    (if (world.hour != null) n * 360.98564736629 + world.hour * 15 else 280.46061837 + 360.98564736629 * n + lon).mod(360.0),
                    heavens.lat,
                ),
                spot = spot,
                key = "${if (model) "h${world.hour}" else "r"}|$lat|$lon|${"%.3f".format(java.util.Locale.ROOT, hold)}",
                cover = if (closed > 0.5) 1.0 else total,
                closed = closed,
                high = fair.high * (1 - closed) * if (report != null && code == 0 && total < 0.1) 0.45 else 1.0,
                rain = falls.rain,
                snow = falls.snow,
                fog = falls.fog,
                storm = falls.storm,
                // Wind is named for where it comes from, and goes the other way.
                wind = doubleArrayOf(-sinD(from) * drift, -cosD(from) * drift),
                stream = doubleArrayOf(-sinD(far) * stream, -cosD(far) * stream),
                damp = clamp(0.35 + fair.cover * 0.5 + fair.high * 0.3),
            )
        }

        /** Where in the width of the picture the low sun is held when nobody has said where the face leaves a gap: a little left of the middle. */
        fun gap(aspect: Double) = clamp(0.5 - 0.145 / aspect, 0.4, 0.44)
    }
}

/** The weather codes of Open-Meteo, as amounts from 0 to 1. */
private class Wet(val rain: Double, val snow: Double, val fog: Double, val storm: Double) {
    companion object {
        fun of(code: Int) = Wet(
            rain = when (code) {
                51 -> 0.2
                53 -> 0.32
                55, 61 -> 0.45
                63 -> 0.7
                65, 82 -> 1.0
                66, 80 -> 0.5
                67 -> 0.8
                81 -> 0.75
                in 95..99 -> 0.85
                else -> 0.0
            },
            snow = when (code) {
                71, 77 -> 0.4
                73 -> 0.7
                75, 86 -> 1.0
                85 -> 0.6
                else -> 0.0
            },
            fog = if (code == 45 || code == 48) 1.0 else 0.0,
            storm = if (code >= 95) 1.0 else 0.0,
        )
    }
}

/** The fair weather of a day without a report: one set of numbers for the day and the place. */
private class Fair(val cover: Double, val high: Double, val wind: Double, val from: Double, val veer: Double, val jet: Double) {
    fun towards(next: Fair, t: Double) = Fair(
        mix(cover, next.cover, t),
        mix(high, next.high, t),
        mix(wind, next.wind, t),
        from + half(next.from - from) * t,
        mix(veer, next.veer, t),
        mix(jet, next.jet, t),
    )

    companion object {
        fun of(day: Int, spot: Int): Fair {
            val dice = Dice((day * -1640531535) xor spot)
            return Fair(
                cover = 0.1 + dice.roll() * 0.32,
                high = 0.25 + dice.roll() * 0.55,
                wind = 6 + dice.roll() * 16,
                from = dice.roll() * 360,
                veer = 10 + dice.roll() * 40,
                jet = 0.6 + dice.roll() * 0.8,
            )
        }
    }
}

/**
 * Where a time zone is, near enough for dawn and dusk: latitude and longitude in whole degrees, old
 * names included. A zone that is not listed gets the latitude of its region, and its longitude from its clock.
 */
internal object Zones {
    private val TOWNS = mapOf(
        "Europe" to (50 to "London 52 0,Dublin 53 -6,Lisbon 39 -9,Madrid 40 -4,Paris 49 2,Brussels 51 4,Amsterdam 52 5,Berlin 52 13,Zurich 47 9,Vienna 48 16,Rome 42 12,Prague 50 14,Budapest 48 19,Warsaw 52 21,Copenhagen 56 13,Oslo 60 11,Stockholm 59 18,Helsinki 60 25,Tallinn 59 25,Riga 57 24,Vilnius 55 25,Athens 38 24,Bucharest 44 26,Sofia 43 23,Belgrade 45 20,Kyiv 50 31,Kiev 50 31,Istanbul 41 29,Moscow 56 38"),
        "America" to (38 to "St_Johns 48 -53,Halifax 45 -64,New_York 41 -74,Toronto 44 -79,Chicago 42 -88,Winnipeg 50 -97,Denver 40 -105,Edmonton 54 -113,Phoenix 33 -112,Los_Angeles 34 -118,Vancouver 49 -123,Anchorage 61 -150,Mexico_City 19 -99,Havana 23 -82,Puerto_Rico 18 -66,Panama 9 -80,Bogota 5 -74,Caracas 10 -67,Guayaquil -2 -80,Lima -12 -77,La_Paz -16 -68,Santiago -33 -71,Argentina/Buenos_Aires -35 -58,Buenos_Aires -35 -58,Montevideo -35 -56,Sao_Paulo -24 -47,Manaus -3 -60"),
        "Asia" to (32 to "Jerusalem 32 35,Beirut 34 36,Riyadh 25 47,Baghdad 33 44,Tehran 36 51,Dubai 25 55,Karachi 25 67,Kolkata 23 88,Calcutta 23 88,Kathmandu 28 85,Katmandu 28 85,Colombo 7 80,Dhaka 24 90,Dacca 24 90,Yangon 17 96,Rangoon 17 96,Bangkok 14 101,Ho_Chi_Minh 11 107,Saigon 11 107,Jakarta -6 107,Singapore 1 104,Kuala_Lumpur 3 102,Manila 15 121,Hong_Kong 22 114,Taipei 25 122,Shanghai 31 121,Seoul 38 127,Tokyo 36 140,Almaty 43 77,Tashkent 41 69,Novosibirsk 55 83,Vladivostok 43 132"),
        "Africa" to (5 to "Casablanca 34 -8,Algiers 37 3,Tunis 37 10,Cairo 30 31,Lagos 6 3,Accra 6 0,Nairobi -1 37,Addis_Ababa 9 39,Johannesburg -26 28"),
        "Australia" to (-32 to "Perth -32 116,Adelaide -35 139,Darwin -12 131,Brisbane -27 153,Sydney -34 151,Melbourne -38 145,Hobart -43 147"),
        "Pacific" to (-14 to "Honolulu 21 -158,Auckland -37 175"),
        "Atlantic" to (35 to "Reykjavik 64 -22"),
        "Indian" to (-12 to ""),
    )

    fun placeOf(zone: ZoneId, date: LocalDate): Pair<Double, Double> {
        val region = zone.id.substringBefore('/')
        val town = zone.id.substringAfter('/', "")
        val (latitude, towns) = TOWNS[region] ?: (40 to "")
        towns.split(',').map { it.split(' ') }.firstOrNull { it[0] == town && town.isNotEmpty() }
            ?.let { return it[1].toDouble() to it[2].toDouble() }
        // Winter is when the clock is furthest behind.
        val offset = listOf(1, 7).minOf { month -> date.withDayOfMonth(1).withMonth(month).atStartOfDay(zone).offset.totalSeconds }
        return latitude.toDouble() to offset / 240.0
    }
}
