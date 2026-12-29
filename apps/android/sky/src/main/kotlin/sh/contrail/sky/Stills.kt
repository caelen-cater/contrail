package sh.contrail.sky

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** A finished picture of the sky, drawn beforehand by the engine in `sky/`. A picture without a [side] is good for the morning and the evening, and a [tall] one is for displays that stand upright. */
data class Still(val file: String, val above: Boolean, val kind: Kind, val height: Double, val side: Side? = null, val tall: Boolean = false) {
    enum class Side { RISING, SETTING }
}

/**
 * The sky as finished pictures, for a device that cannot draw it, and for the first moment on one that can.
 *
 * All pictures of one weather show the same clouds from the same place, with the sun at different heights: laid over
 * each other by their share they are one sky, whose light changes with the hours. This is `pictures.js` of the home
 * screen of the receiver for Linux, and a test holds it to that.
 */
class Stills(private val all: List<Still>) {
    /** Which pictures make the sky of a moment, and by which share. The shares add up to one. */
    fun mixture(moment: Moment, tall: Boolean = false): List<Pair<Still, Double>> {
        val shaped = all.filter { it.tall == tall }.ifEmpty { all }
        val here = shaped.filter { it.above == moment.above }.ifEmpty { shaped }
        var kind: Kind? = moment.kind
        while (kind != null && here.none { it.kind == kind }) kind = INSTEAD[kind]
        val good = if (kind == null) here else here.filter { it.kind == kind }

        val night = moment.past.mod(360.0)
        val setting = if (abs(moment.past) < 90) smooth(-TURN, TURN, moment.past) else 1 - smooth(180 - TURN, 180 + TURN, night)
        val shares = LinkedHashMap<Still, Double>()
        for ((side, share) in listOf(Still.Side.RISING to 1 - setting, Still.Side.SETTING to setting)) {
            if (share <= 0) continue
            val row = good.filter { it.side == null || it.side == side }.sortedBy { it.height }
            if (row.isEmpty()) continue
            val at = row.indexOfFirst { it.height > moment.height }.let { if (it < 0) row.size else it }
            val under = row[max(0, at - 1)]
            val over = row[min(row.size - 1, at)]
            val t = if (under == over) 0.0 else smooth(0.33, 0.67, (moment.height - under.height) / (over.height - under.height))
            for ((still, part) in listOf(under to 1 - t, over to t)) if (part * share > 0.004) shares[still] = (shares[still] ?: 0.0) + part * share
        }
        val sum = shares.values.sum()
        return shares.map { (still, share) -> still to share / sum }
    }

    private companion object {
        /** What stands in for a weather that has no pictures of its own. */
        val INSTEAD = mapOf(Kind.THUNDER to Kind.RAIN, Kind.RAIN to Kind.OVERCAST, Kind.SNOW to Kind.OVERCAST, Kind.FOG to Kind.OVERCAST, Kind.OVERCAST to Kind.FAIR, Kind.CLEAR to Kind.FAIR)

        /** Degrees the sun goes round before and after its highest and its lowest place, in which morning turns into afternoon. */
        const val TURN = 7.0
    }
}
