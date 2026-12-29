package sh.contrail.tv

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalResources
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.launch
import sh.contrail.core.ContrailException
import sh.contrail.core.PairedDevice
import sh.contrail.core.readRelayAddress
import sh.contrail.engine.Approval
import sh.contrail.engine.CardShape
import sh.contrail.engine.ClockStyle
import sh.contrail.engine.Outlook
import sh.contrail.engine.Settings
import sh.contrail.engine.Town
import sh.contrail.engine.UnitChoice
import sh.contrail.engine.View
import sh.contrail.engine.WeatherDetail
import sh.contrail.shared.Device
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.display.Pane

internal enum class Page { MAIN, NAME, HOME, VIEW, WEATHER, CARD, PLACE, UNIT, CLOCK, WHO, DEVICES, SERVER, ABOUT, LICENCES }

/** The settings, on a pane over the sky, for a remote with four arrows and one button. */
@Composable
fun SettingsPanel(device: Device, view: View, settings: Settings, onClose: () -> Unit, onLeave: () -> Unit) {
    val pages = remember { mutableStateListOf(Page.MAIN) }
    // Whoever comes back to a page finds the focus where they left it.
    var left by remember { mutableStateOf<Page?>(null) }
    val up = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { up.animateTo(1f, tween(320, easing = Tokens.Motion.easeOut)) }
    val back: () -> Unit = {
        if (pages.size > 1) left = pages.removeAt(pages.lastIndex) else scope.launch {
            up.animateTo(0f, tween(200, easing = Tokens.Motion.easeIn))
            onClose()
        }
    }
    BackHandler(onBack = back)
    val change = { it: (Settings) -> Settings -> device.settings.change(it) }

    SettingsFrame({ up.value }) {
        AnimatedContent(
            pages.last() to pages.size,
            transitionSpec = {
                val forward = if (targetState.second > initialState.second) 1 else -1
                (fadeIn(tween(220)) + slideInHorizontally(tween(260, easing = Tokens.Motion.easeOut)) { it / 16 * forward }) togetherWith fadeOut(tween(90))
            },
            label = "page",
        ) { (page, _) ->
            val go = { next: Page ->
                left = null
                pages.add(next)
                Unit
            }
            when (page) {
                Page.MAIN -> {
                    val devices by device.receiver.devices.collectAsStateWithLifecycle()
                    MainPage(view, settings, devices, change, go, left, device.receiver::changeCode, onClose, onLeave)
                }
                Page.NAME -> TextPage(
                    "What is this display called?", "People see this name when they cast.", settings.name, "Kitchen TV",
                    save = { name ->
                        if (name.isBlank()) "Give it a name, such as the room it is in." else {
                            change { it.copy(name = name.trim().take(48)) }
                            back()
                            null
                        }
                    },
                )
                Page.HOME -> HomePage(settings, change, go, left)
                Page.VIEW -> ChoicePage(
                    "View of the sky", null, settings.view,
                    listOf(
                        Choice(Outlook.GROUND, "From the ground", "A bay, under the weather there is."),
                        Choice(Outlook.ABOVE, "Above the clouds", "As from the window of an aircraft."),
                        Choice(Outlook.TURNS, "Take turns", "Each for half an hour."),
                    ),
                ) { choice -> change { it.copy(view = choice) }; back() }
                Page.WEATHER -> ChoicePage(
                    "Weather", null, settings.weather,
                    listOf(
                        Choice(WeatherDetail.OFF, "Off"),
                        Choice(WeatherDetail.SIMPLE, "Temperature", "With a small picture of the sky."),
                        Choice(WeatherDetail.DETAILED, "Temperature, sky, high and low", "The sky in words too, and the place."),
                    ),
                ) { choice -> change { it.copy(weather = choice) }; back() }
                Page.CARD -> ChoicePage(
                    "Code card", null, settings.card,
                    listOf(Choice(CardShape.TALL, "Tall", "The code under the QR code."), Choice(CardShape.WIDE, "Wide", "The code beside the QR code.")),
                ) { choice -> change { it.copy(card = choice) }; back() }
                Page.PLACE -> PlacePage(device, settings, change, back)
                Page.UNIT -> ChoicePage(
                    "Temperature in", null, settings.unit,
                    listOf(Choice(UnitChoice.AUTO, "The unit of the country"), Choice(UnitChoice.CELSIUS, "Celsius"), Choice(UnitChoice.FAHRENHEIT, "Fahrenheit")),
                ) { choice -> change { it.copy(unit = choice) }; back() }
                Page.CLOCK -> ChoicePage(
                    "Time with", null, settings.clock,
                    listOf(Choice(ClockStyle.AUTO, "As this television is set"), Choice(ClockStyle.TWELVE, "12 hours", "As in 7:05 pm."), Choice(ClockStyle.TWENTY_FOUR, "24 hours", "As in 19:05.")),
                ) { choice -> change { it.copy(clock = choice) }; back() }
                Page.WHO -> WhoPage(settings, change)
                Page.DEVICES -> DevicesPage(device)
                Page.SERVER -> ServerPage(settings, change, back)
                Page.ABOUT -> AboutPage(go)
                Page.LICENCES -> LicencesPage()
            }
        }
    }
}

/** The pane that the settings lie on. [there] is how far it has come in. */
@Composable
internal fun SettingsFrame(there: () -> Float = { 1f }, content: @Composable () -> Unit) = with(LocalMeasures.current) {
    Box(Modifier.fillMaxSize(), Alignment.CenterEnd) {
        Pane(
            4.4.vmin,
            Modifier.padding(4.vmin).width(88.vmin).fillMaxHeight().graphicsLayer {
                alpha = there()
                translationX = (1 - there()) * 8.vminPx
            },
            content,
        )
    }
}

internal typealias Change = ((Settings) -> Settings) -> Unit

@Composable
internal fun MainPage(
    view: View, settings: Settings, devices: List<PairedDevice>, change: Change = {}, go: (Page) -> Unit = {}, from: Page? = null,
    onNewCode: () -> Unit = {}, onClose: () -> Unit = {}, onLeave: () -> Unit = {},
) {
    PanelPage("Settings") {
        Line("Name", settings.name, first = from == null || from == Page.NAME) { go(Page.NAME) }
        Line("Home screen", "Sky, clock and card", first = from == Page.HOME) { go(Page.HOME) }
        Line("Place", settings.place?.name?.ifBlank { "Set" } ?: "Not set", first = from == Page.PLACE) { go(Page.PLACE) }
        Gap()
        Line("Who can cast", settings.approval.words, first = from == Page.WHO) { go(Page.WHO) }
        Line("Remembered devices", if (devices.isEmpty()) "None" else devices.size.toString(), first = from == Page.DEVICES) { go(Page.DEVICES) }
        Line("New code", view.pairing.code?.joinToString(" ") ?: "") { onNewCode() }
        Switch("Show the code during a cast", settings.codeDuringCast) { change { it.copy(codeDuringCast = !it.codeDuringCast) } }
        Gap()
        Line("Server", settings.relay.ifBlank { "None" }, first = from == Page.SERVER) { go(Page.SERVER) }
        Line("About Contrail", BuildConfig.VERSION_NAME, first = from == Page.ABOUT) { go(Page.ABOUT) }
        Line("Close settings", "") { onClose() }
        Line("Leave Contrail", "") { onLeave() }
    }
}

private val Approval.words
    get() = when (this) {
        Approval.ONSCREEN -> "Asks first"
        Approval.OPEN -> "Anyone with the code"
        Approval.ALLOWLIST -> "Only devices it knows"
    }

@Composable
internal fun HomePage(settings: Settings, change: Change, go: (Page) -> Unit, from: Page? = null) = PanelPage("Home screen", "What this display shows when nothing is being cast.") {
    Line(
        "View of the sky",
        when (settings.view) {
            Outlook.GROUND -> "From the ground"
            Outlook.ABOVE -> "Above the clouds"
            Outlook.TURNS -> "Take turns"
        },
        first = from == null || from == Page.VIEW,
    ) { go(Page.VIEW) }
    Gap()
    Switch("Name of the display", settings.showName) { change { it.copy(showName = !it.showName) } }
    Switch("Clock", settings.showClock) { change { it.copy(showClock = !it.showClock) } }
    Switch("Date", settings.showDate) { change { it.copy(showDate = !it.showDate) } }
    Gap()
    Line(
        "Weather",
        when {
            settings.place == null -> "Needs a place"
            settings.weather == WeatherDetail.OFF -> "Off"
            settings.weather == WeatherDetail.SIMPLE -> "Temperature"
            else -> "Detailed"
        },
        first = from == Page.WEATHER || from == Page.PLACE,
    ) { go(if (settings.place == null) Page.PLACE else Page.WEATHER) }
    Line(
        "Temperature in",
        when (settings.unit) {
            UnitChoice.AUTO -> "By country"
            UnitChoice.CELSIUS -> "Celsius"
            UnitChoice.FAHRENHEIT -> "Fahrenheit"
        },
        first = from == Page.UNIT,
    ) { go(Page.UNIT) }
    Line(
        "Time with",
        when (settings.clock) {
            ClockStyle.AUTO -> "Like this television"
            ClockStyle.TWELVE -> "12 hours"
            ClockStyle.TWENTY_FOUR -> "24 hours"
        },
        first = from == Page.CLOCK,
    ) { go(Page.CLOCK) }
    Line("Code card", if (settings.card == CardShape.TALL) "Tall" else "Wide", first = from == Page.CARD) { go(Page.CARD) }
}

internal const val PLACE_WORDS = "The home screen then shows its weather, and the sun and the moon as high as they are there. " +
    "Open-Meteo.com is told the place to about a kilometre, and nothing else."

@Composable
private fun PlacePage(device: Device, settings: Settings, change: Change, back: () -> Unit) {
    var found by remember { mutableStateOf<List<Town>?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val towns = found
    if (towns != null) {
        BackHandler { found = null }
        PanelPage("Which one?") {
            towns.forEachIndexed { i, town ->
                Line(town.place.name.ifBlank { "${town.place.lat}, ${town.place.lon}" }, town.whereabouts, first = i == 0) {
                    change { it.copy(place = town.place) }
                    back()
                }
            }
        }
        return
    }
    TextPage(
        "Where is this display?",
        PLACE_WORDS,
        settings.place?.name.orEmpty(), "A town, such as Chicago",
        note = note,
        button = "Find",
        extra = if (settings.place == null) null else "Forget this place" to {
            change { it.copy(place = null) }
            back()
        },
    ) { name ->
        note = "Looking for it"
        device.towns.find(name) { answer ->
            scope.launch {
                note = when {
                    answer == null -> "Towns cannot be looked up now. Check the network and try again."
                    answer.isEmpty() -> "There is no town of that name. Try a larger one nearby."
                    else -> null
                }
                found = answer?.takeIf { it.isNotEmpty() }
            }
        }
        null
    }
}

@Composable
internal fun WhoPage(settings: Settings, change: Change) = PanelPage("Who can cast") {
    Radio("Ask on this display", "New devices wait until someone here says yes.", settings.approval == Approval.ONSCREEN, first = true) { change { it.copy(approval = Approval.ONSCREEN) } }
    Radio("Anyone with the code", "Good for guests. They are forgotten afterwards.", settings.approval == Approval.OPEN) { change { it.copy(approval = Approval.OPEN) } }
    Radio("Only devices it knows", "Nobody new gets in.", settings.approval == Approval.ALLOWLIST) { change { it.copy(approval = Approval.ALLOWLIST) } }
    Gap()
    Switch("Change the code often", settings.rotateCode, about = "After every cast, and every hour.") { change { it.copy(rotateCode = !it.rotateCode) } }
}

@Composable
private fun DevicesPage(device: Device) {
    val devices by device.receiver.devices.collectAsStateWithLifecycle()
    var chosen by remember { mutableStateOf<PairedDevice?>(null) }
    val it = chosen
    if (it != null) {
        BackHandler { chosen = null }
        PanelPage("Forget ${it.name}?", "It has to ask again before it can cast here.") {
            Line("Forget it", "", first = true) {
                device.receiver.forget(it.device)
                chosen = null
            }
            Line("Keep it", "") { chosen = null }
        }
        return
    }
    PanelPage("Remembered devices", if (devices.isEmpty()) "Nobody yet. Devices you allow are remembered here, and cast without asking again." else "These cast without asking. Choose one to forget it.") {
        devices.forEachIndexed { i, one ->
            Line(one.name, if (one.connected) "Connected" else "Last here ${DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(one.lastSeenAt))}", first = i == 0) { chosen = one }
        }
        if (devices.isEmpty()) Nowhere()
    }
}

@Composable
internal fun ServerPage(settings: Settings, change: Change, back: () -> Unit) = TextPage(
    "Server",
    "It helps devices find this display, and cannot see what is cast. It can be your own, such as 192.168.1.5:8443. Without one, only Contrail apps on this network can cast here.",
    settings.relay, Settings.HOME_RELAY,
    extra = if (settings.relay == Settings.HOME_RELAY) null else "Use ${Settings.HOME_RELAY}" to {
        change { it.copy(relay = Settings.HOME_RELAY) }
        back()
    },
    address = true,
) { text ->
    try {
        val address = text.trim().trimEnd('/')
        val relay = if (address.isEmpty()) "" else readRelayAddress(address).address
        change { it.copy(relay = relay) }
        back()
        null
    } catch (_: ContrailException) {
        "That is not an address. It looks like contrail.sh or 192.168.1.5:8443."
    }
}

@Composable
internal fun AboutPage(go: (Page) -> Unit) = PanelPage(
    "Contrail ${BuildConfig.VERSION_NAME}",
    "Put a screen, a video or a file on any display, on the same network or over the internet. Open source, and nobody needs an account.\n\n" +
        "Protected video, as from Netflix or Disney+, cannot be cast: its owners only allow certain devices.\n\n" +
        "The weather is by Open-Meteo.com, under CC BY 4.0. The map of the moon is by NASA, and the stars are those of the Yale Bright Star Catalogue.",
) {
    Line("Licences", "", first = true) { go(Page.LICENCES) }
}

@Composable
private fun LicencesPage() {
    val resources = LocalResources.current
    val text = remember { resources.openRawResource(sh.contrail.shared.R.raw.licences).bufferedReader().use { it.readText() } }
    ReadingPage("Licences", text)
}
