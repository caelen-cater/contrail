package sh.contrail.sky

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.math.floor

/** Where the sky is seen from. */
enum class Outlook { GROUND, ABOVE, TURNS }

/** What a display knows about the sky outside. The moment of it comes from the clock. */
data class World(
    /** Where the display is, once its owner has said. */
    val lat: Double? = null,
    val lon: Double? = null,
    val weather: Report? = null,
    val outlook: Outlook = Outlook.TURNS,
    /** Forces the time of day in previews, such as 19.5: an hour of a model day, with the sun up from 6.1 to 18.9. */
    val hour: Double? = null,
    val zone: ZoneId = ZoneId.systemDefault(),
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
        val celsius: Double? = null,
        /** The same up to 3 km, up to 8 km and above. */
        val low: Double? = null,
        val mid: Double? = null,
        val high: Double? = null,
        /** How far one sees, and how deep snow lies, in metres. */
        val sight: Double? = null,
        val depth: Double? = null,
        /** When it was measured, in milliseconds since 1970. */
        val at: Long? = null,
    )

    /** Where the sun is worked out for: what the owner has said, or what the time zone says. */
    fun place(now: Long): Pair<Double, Double> =
        if (lat != null && lon != null) lat to lon else Zones.placeOf(zone, Instant.ofEpochMilli(now).atZone(zone).toLocalDate())

    /** What there is to see at a moment, in milliseconds since 1970. */
    fun at(now: Long): Moment {
        val (lat, lon) = place(now)
        val sun = if (hour == null) Sun.at(now.toDouble(), lat, lon) else model(hour, south = lat < 0)
        val above = outlook == Outlook.ABOVE || (outlook == Outlook.TURNS && floor(now / HALF_HOUR).toLong() % 2 == 1L)
        return Moment(above, Kind.of(weather), sun.height, sun.past)
    }

    companion object {
        private const val HALF_HOUR = 1_800_000.0

        /** An hour of the model day: a real day at a real place, 64 degrees high at half past twelve. */
        internal fun model(hour: Double, south: Boolean): Sun {
            val lat = if (south) -34.0 else 34.0
            val noon = LocalDate.of(2025, if (south) 10 else 4, if (south) 14 else 11).atTime(12, 0).toInstant(ZoneOffset.UTC).toEpochMilli().toDouble()
            return Sun.at(noon + (hour - 12.5 - Sun.at(noon, lat, 0.0).past / 15) * 3_600_000, lat, 0.0)
        }
    }
}

/** The kinds of weather that there are pictures of. */
enum class Kind(val word: String) {
    CLEAR("clear"), FAIR("fair"), OVERCAST("overcast"), FOG("fog"), RAIN("rain"), SNOW("snow"), THUNDER("thunder");

    companion object {
        /** Fair weather where nobody has said what it is like. */
        fun of(report: World.Report?): Kind {
            val code = report?.code ?: return FAIR
            return when {
                code >= 95 -> THUNDER
                code in 71..77 || code == 85 || code == 86 -> SNOW
                code >= 51 -> RAIN
                code == 45 || code == 48 -> FOG
                report.cloud > 84 -> OVERCAST
                report.cloud < 12 -> CLEAR
                else -> FAIR
            }
        }
    }
}

/** The sky of a moment, as far as finished pictures know it: [height] and [past] are those of the [Sun]. */
data class Moment(val above: Boolean, val kind: Kind, val height: Double, val past: Double)
