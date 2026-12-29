package sh.contrail.sky

import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test

/** The same pictures at the same time as on a display with the receiver for Linux, whose answers `tools/sky.mjs` has written down. */
class SameSkyTest {
    private val said = Json.parseToJsonElement(checkNotNull(javaClass.getResource("/sky.json")).readText()).jsonObject

    private fun rows(name: String) = said.getValue(name).jsonArray.map { it.jsonArray }
    private fun JsonArray.text(i: Int) = this[i].jsonPrimitive.content
    private fun JsonArray.number(i: Int) = this[i].jsonPrimitive.double
    private fun kind(word: String) = Kind.entries.single { it.word == word }

    private val stills = Stills(rows("stills").map { row ->
        Still(row.text(0), row.text(1) == "above", kind(row.text(2)), row.number(3), Still.Side.entries.firstOrNull { it.name.lowercase() == row.text(4) })
    })

    @Test
    fun `the sun stands where it does there`() {
        for (row in rows("suns")) {
            val sun = Sun.at(row.number(0), row.number(1), row.number(2))
            assertEquals("$row", row.number(3), sun.height, 1e-5)
            assertEquals("$row", row.number(4), sun.past, 1e-5)
        }
    }

    @Test
    fun `a zone stands for the same place`() {
        val day = LocalDate.of(2026, 12, 25)
        for (row in rows("zones")) assertEquals(row.number(1) to row.number(2), Zones.placeOf(ZoneId.of(row.text(0)), day))
    }

    @Test
    fun `a code and a share of cloud are the same kind of weather`() {
        for (row in rows("kinds")) assertEquals("$row", row.text(2), Kind.of(World.Report(row[0].jsonPrimitive.int, row[1].jsonPrimitive.int, 10.0, 240.0)).word)
        assertEquals("nobody knows the weather", Kind.FAIR, Kind.of(null))
    }

    @Test
    fun `the views take turns, and an hour of the model day is the same moment`() {
        for (row in rows("moments")) {
            val world = World(
                row.number(4), 0.0, World.Report(row[2].jsonPrimitive.int, row[3].jsonPrimitive.int, 10.0, 240.0),
                Outlook.valueOf(row.text(1).uppercase()), row.number(0),
            )
            val moment = world.at(row[5].jsonPrimitive.long)
            assertEquals("$row", row.text(6) == "above", moment.above)
            assertEquals("$row", row.text(7), moment.kind.word)
            assertEquals("$row", row.number(8), moment.height, 1e-5)
            assertEquals("$row", row.number(9), moment.past, 1e-5)
        }
    }

    @Test
    fun `a display that stands upright has pictures of its own, and those of the others while there are none`() {
        val noon = Moment(false, Kind.CLEAR, 40.0, 0.0)
        val wide = Still("wide", false, Kind.CLEAR, 40.0)
        val tall = Still("tall", false, Kind.CLEAR, 40.0, tall = true)
        assertEquals(listOf(tall), Stills(listOf(wide, tall)).mixture(noon, tall = true).map { it.first })
        assertEquals(listOf(wide), Stills(listOf(wide, tall)).mixture(noon).map { it.first })
        assertEquals(listOf(wide), Stills(listOf(wide)).mixture(noon, tall = true).map { it.first })
    }

    @Test
    fun `the same pictures are mixed by the same shares`() {
        for (row in rows("mixtures")) {
            val mixture = stills.mixture(Moment(row.text(0) == "above", kind(row.text(1)), row.number(2), row.number(3)))
            assertEquals("$row", row[4].jsonArray.map { it.jsonArray.text(0) }, mixture.map { it.first.file })
            row[4].jsonArray.forEachIndexed { i, one -> assertEquals("$row", one.jsonArray.number(1), mixture[i].second, 1e-5) }
        }
    }

    @Test
    fun `a picture looks the same to the words in front of it`() {
        val wanted = said.getValue("look").jsonObject
        fun three(name: String) = wanted.getValue(name).jsonArray.map { it.jsonPrimitive.double }
        fun size(name: String) = wanted.getValue(name).jsonPrimitive.int
        val look = Look.of(wanted.getValue("pixels").jsonArray.map { it: JsonElement -> it.jsonPrimitive.int }.toIntArray(), size("width"), size("height"), 30.0)
        fun same(name: String, vararg found: Double) = three(name).forEachIndexed { i, v -> assertEquals("$name, $i", v, found[i], 1e-5) }
        assertEquals(wanted.getValue("light").jsonPrimitive.double, look.light, 1e-5)
        same("ground", look.ground.red, look.ground.green, look.ground.blue)
        same("top", look.top.red, look.top.green, look.top.blue)
        same("name", look.name.min, look.name.max, look.name.mean)
        same("left", look.left.min, look.left.max, look.left.mean)
        same("right", look.right.min, look.right.max, look.right.mean)
    }
}
