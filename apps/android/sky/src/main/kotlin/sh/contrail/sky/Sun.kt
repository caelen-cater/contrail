package sh.contrail.sky

import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.tan

/**
 * How high the sun stands, in degrees as it is seen, and how far it has gone since it was highest: negative in the
 * morning, and 180 at midnight.
 *
 * This is `bearing.js` of the home screen of the receiver for Linux, as far as finished pictures need it.
 */
class Sun(val height: Double, val past: Double) {
    companion object {
        /** [ms] is in milliseconds since 1970. */
        fun at(ms: Double, lat: Double, lon: Double): Sun {
            val here = clamp(lat, -89.0, 89.0)
            // Days since noon on the first of January 2000, in Greenwich, for the low-precision formulae of the Astronomical Almanac.
            val n = ms / 86_400_000 - 10957.5
            val g = 357.528 + 0.9856003 * n
            val along = 280.46 + 0.9856474 * n + 1.915 * sinD(g) + 0.02 * sinD(2 * g)
            val tilt = 23.439 - 0.0000004 * n
            val ascension = atan2(cosD(tilt) * sinD(along), cosD(along)) / RAD
            val declination = asin(sinD(tilt) * sinD(along)) / RAD
            val past = half(280.46061837 + 360.98564736629 * n + lon - ascension)
            val height = asin(clamp(sinD(here) * sinD(declination) + cosD(here) * cosD(declination) * cosD(past), -1.0, 1.0)) / RAD
            return Sun(lifted(height), past)
        }

        /** The air lifts what is near the horizon by about half a degree. */
        private fun lifted(height: Double) =
            height + 1.02 / tan((max(height, -1.0) + 10.3 / (max(height, -1.0) + 5.11)) * RAD) / 60 * smooth(-5.0, -1.0, height)

        private fun sinD(degrees: Double) = sin(degrees * RAD)

        private fun cosD(degrees: Double) = cos(degrees * RAD)

        private fun half(a: Double) = (a + 180).mod(360.0) - 180

        private const val RAD = PI / 180
    }
}

/**
 * Where a time zone is, near enough for dawn and dusk: latitude and longitude in whole degrees, old names included. A zone
 * that is not listed gets the latitude of its region, and its longitude from its clock.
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
