package sh.contrail.tv

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import sh.contrail.engine.Phase
import sh.contrail.engine.View
import sh.contrail.engine.Weather
import sh.contrail.shared.Device
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.design.type
import sh.contrail.shared.display.Controls
import sh.contrail.shared.display.Display
import sh.contrail.shared.display.Glass
import sh.contrail.shared.display.Pane
import sh.contrail.shared.display.Question
import sh.contrail.shared.display.rememberWorld
import sh.contrail.shared.sky.SkyPainter

/** A moment and a weather that a test has chosen, so that its pictures are alike. */
internal class Staged(val hour: Double?, val now: Long?, val weather: Weather?)

/** What is over the display, when something is. */
private enum class Over { SETTINGS, STOP }

@Composable
fun Television(device: Device, sky: SkyPainter, remote: Remote, onAwake: (Boolean) -> Unit, onLeave: () -> Unit) {
    val received by device.receiver.view.collectAsStateWithLifecycle()
    val staged = forTests()
    val view = staged?.weather?.let { received.copy(weather = it) } ?: received
    val settings by device.settings.values.collectAsStateWithLifecycle()
    var over by remember { mutableStateOf<Over?>(null) }
    // Counts the keys that ask for the controls, so that each one starts their time again.
    var asked by remember { mutableIntStateOf(0) }
    var controls by remember { mutableStateOf(false) }
    var hint by remember { mutableIntStateOf(0) }
    val casting = view.phase != Phase.HOME
    val film = view.cast?.takeIf { !it.live && it.duration != null }

    LaunchedEffect(over) { onAwake(over != Over.SETTINGS) }
    LaunchedEffect(settings) { device.receiver.settingsChanged() }
    // A question about someone new, and the start and the end of a cast, are more important than what was open.
    LaunchedEffect(view.approval?.id, casting) { if (view.approval != null || casting || over == Over.STOP) over = null }
    LaunchedEffect(asked) {
        if (asked == 0) return@LaunchedEffect
        controls = true
        delay(4_000)
        controls = false
    }
    LaunchedEffect(hint) {
        if (hint == 0) return@LaunchedEffect
        delay(5_000)
        hint = 0
    }

    val now by rememberUpdatedState(view)
    val top by rememberUpdatedState(over)
    DisposableEffect(remote) {
        remote.listener = { key -> pressed(key, now, top, device, open = { over = it }, ask = { asked++ }, tell = { hint++ }) }
        onDispose { remote.listener = null }
    }
    BackHandler(enabled = over != null || casting || view.approval != null) {
        when {
            view.approval != null -> view.approval?.let { device.receiver.answer(it.id, allow = false, remember = false) }
            over != null -> over = null
            else -> over = Over.STOP
        }
    }

    val world = rememberWorld(view, settings).let { if (staged == null) it else it.copy(hour = staged.hour) }
    Display(
        view, settings, device.player, sky,
        onShown = device.receiver::screensShow,
        onAnswer = device.receiver::answer,
        modifier = Modifier.onPreviewKeyEvent { Remote.heldOk(it.nativeKeyEvent) },
        world = world,
        now = staged?.now,
        // The controls of a film have the lower edge, and a question or the settings have everything.
        codeAt = if (over != null) null else if (film != null) Alignment.TopEnd else Alignment.BottomEnd,
    ) {
        with(LocalMeasures.current) {
            Box(Modifier.fillMaxSize()) {
                val fade = fadeIn(tween(200)) to fadeOut(tween(320))
                AnimatedVisibility(film != null && controls && over == null && view.approval == null, Modifier.align(Alignment.BottomStart).padding(4.vmin), fade.first, fade.second) {
                    film?.let { Controls(it) }
                }
                AnimatedVisibility(hint > 0 && over == null && !casting && view.approval == null, Modifier.align(Alignment.TopEnd).padding(4.vmin), fade.first, fade.second) {
                    Pane(3.vmin) {
                        BasicText("Press OK for settings", Modifier.padding(horizontal = 2.8.vmin, vertical = 1.7.vmin), style = type(2.6.vminText, Glass.ink, 520, 104f, Cut.LABEL, line = 1.2))
                    }
                }
                if (over == Over.STOP) {
                    view.cast?.let { cast ->
                        Question("Stop what ${cast.by} is showing?", "Stop", "Keep it on", { stop ->
                            if (stop) device.receiver.endCast()
                            over = null
                        }, Modifier.align(Alignment.BottomCenter).padding(6.vmin))
                    }
                }
                if (over == Over.SETTINGS) SettingsPanel(device, view, settings, onClose = { over = null }, onLeave = onLeave)
            }
        }
    }
}

/** What a key does that nothing with the focus has taken. True when it did something. */
private fun pressed(key: Remote.Key, view: View, over: Over?, device: Device, open: (Over) -> Unit, ask: () -> Unit, tell: () -> Unit): Boolean {
    if (over != null || view.approval != null) return false
    if (view.phase == Phase.HOME) {
        if (key == Remote.Key.SELECT || key == Remote.Key.MENU) open(Over.SETTINGS) else tell()
        return true
    }
    val film = view.cast?.takeIf { !it.live && it.duration != null }
    when (key) {
        Remote.Key.SELECT, Remote.Key.PLAY_PAUSE -> if (film != null) device.receiver.togglePlay() else return key != Remote.Key.SELECT
        Remote.Key.PLAY -> if (film != null) device.receiver.play(true)
        Remote.Key.PAUSE -> if (film != null) device.receiver.play(false)
        Remote.Key.BACKWARD -> if (film != null) device.receiver.seekBy(-10_000)
        Remote.Key.FORWARD -> if (film != null) device.receiver.seekBy(10_000)
        Remote.Key.STOP -> device.receiver.endCast()
        Remote.Key.MENU -> open(Over.STOP)
        Remote.Key.OTHER -> {}
    }
    ask()
    return true
}
