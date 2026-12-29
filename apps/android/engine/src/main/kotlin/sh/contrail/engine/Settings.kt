package sh.contrail.engine

import java.io.File
import java.io.IOException
import java.util.Locale
import kotlin.math.roundToLong
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** What the owner of a display can choose. The words are those of the receiver for Linux and its settings file. */
@Serializable
data class Settings(
    val name: String = "",
    /** Empty for a display that is only for its own network. */
    val relay: String = HOME_RELAY,
    val approval: Approval = Approval.ONSCREEN,
    val rotateCode: Boolean = true,
    val remember: Boolean = true,
    val showName: Boolean = true,
    val showClock: Boolean = true,
    val showDate: Boolean = false,
    val weather: WeatherDetail = WeatherDetail.SIMPLE,
    val card: CardShape = CardShape.TALL,
    val view: Outlook = Outlook.TURNS,
    val clock: ClockStyle = ClockStyle.AUTO,
    val codeDuringCast: Boolean = false,
    val place: Place? = null,
    val unit: UnitChoice = UnitChoice.AUTO,
    val volume: Int = 100,
) {
    companion object {
        const val HOME_RELAY = "contrail.sh"
    }
}

@Serializable
enum class Approval {
    /** The display asks about each new device. */
    @SerialName("onscreen")
    ONSCREEN,

    /** Anyone who can see the code. */
    @SerialName("open")
    OPEN,

    /** Only devices it knows already. */
    @SerialName("allowlist")
    ALLOWLIST,
}

@Serializable
enum class WeatherDetail {
    @SerialName("off")
    OFF,

    @SerialName("simple")
    SIMPLE,

    @SerialName("detailed")
    DETAILED,
}

/** Where the sky of the home screen is seen from. */
@Serializable
enum class Outlook {
    @SerialName("ground")
    GROUND,

    @SerialName("above")
    ABOVE,

    /** Each for half an hour. */
    @SerialName("turns")
    TURNS,
}

@Serializable
enum class CardShape {
    @SerialName("tall")
    TALL,

    @SerialName("wide")
    WIDE,
}

@Serializable
enum class ClockStyle {
    @SerialName("auto")
    AUTO,

    @SerialName("12")
    TWELVE,

    @SerialName("24")
    TWENTY_FOUR,
}

@Serializable
enum class UnitChoice {
    /** By the country of the place. */
    @SerialName("auto")
    AUTO,

    @SerialName("c")
    CELSIUS,

    @SerialName("f")
    FAHRENHEIT,
}

/** Where a display is: a name to show, and two decimals of a degree, which is about a kilometre. */
@Serializable
data class Place(val name: String, val lat: Double, val lon: Double, val country: String? = null) {
    companion object {
        fun of(name: String, lat: Double, lon: Double, country: String?): Place? {
            if (!lat.isFinite() || !lon.isFinite() || lat !in -90.0..90.0) return null
            val east = ((lon + 180).mod(360.0)) - 180
            return Place(name.trim(), rounded(lat), rounded(east), country?.uppercase(Locale.ROOT)?.takeIf { it.length == 2 })
        }

        private fun rounded(degrees: Double) = (degrees * 100).roundToLong() / 100.0
    }
}

/** The settings, and the file they are kept in. */
class SettingsStore(private val file: File, first: () -> Settings) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
        encodeDefaults = true
    }
    private val state = MutableStateFlow(read() ?: first())

    val values: StateFlow<Settings> = state.asStateFlow()

    @Synchronized
    fun change(change: (Settings) -> Settings) {
        val next = change(state.value)
        if (next == state.value) return
        state.value = next
        try {
            replace(file, json.encodeToString(Settings.serializer(), next).toByteArray())
        } catch (error: IOException) {
            Log.error("the settings could not be saved", error)
        }
    }

    private fun read(): Settings? = try {
        if (file.exists()) json.decodeFromString(Settings.serializer(), file.readText()) else null
    } catch (error: Exception) {
        Log.error("the settings cannot be read, so they start afresh", error)
        null
    }
}

/** Writes a file so that after a power cut there is the old one or the new one, and never half of either. */
internal fun replace(file: File, bytes: ByteArray) {
    file.parentFile?.mkdirs()
    val fresh = File(file.path + UNFINISHED)
    fresh.outputStream().use {
        it.write(bytes)
        it.fd.sync()
    }
    if (!fresh.renameTo(file)) throw IOException("${file.name} could not be replaced")
}

/** What a file is called until all of it is written. */
internal const val UNFINISHED = ".new"
