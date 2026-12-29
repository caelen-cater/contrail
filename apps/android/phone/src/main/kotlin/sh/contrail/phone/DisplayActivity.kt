package sh.contrail.phone

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import sh.contrail.engine.Phase
import sh.contrail.shared.Device
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.display.Controls
import sh.contrail.shared.display.Display
import sh.contrail.shared.display.PaneButton
import sh.contrail.shared.display.PaneButtons
import sh.contrail.shared.display.rememberWorld
import sh.contrail.shared.sky.SkyStage

/** This tablet or phone as a display that stands somewhere: the same one as on a television, for a finger. */
class DisplayActivity : ComponentActivity() {
    private lateinit var device: Device
    private lateinit var sky: SkyStage

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val phone = Phone.get(this)
        device = Device.get(this, phone.kind, phone.app)
        sky = staged(SkyStage(this))
        prepareDisplayForTests(device)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContent { Stand(device, sky, onLeave = ::finish) }
    }

    override fun onStart() {
        super.onStart()
        device.start(this)
        // A finger opened it, so one can answer a question here, and nobody needs a number for that.
        device.receiver.input()
    }

    override fun onStop() {
        super.onStop()
        device.stop(this)
    }

    override fun onDestroy() {
        super.onDestroy()
        sky.close()
    }

    /** The code stands over a cast for a moment after somebody has touched it. */
    override fun onUserInteraction() {
        super.onUserInteraction()
        device.receiver.input()
        sky.touched()
    }
}

@Composable
private fun Stand(device: Device, sky: SkyStage, onLeave: () -> Unit) {
    val view by device.receiver.view.collectAsStateWithLifecycle()
    val settings by device.settings.values.collectAsStateWithLifecycle()
    var asked by remember { mutableIntStateOf(0) }
    var controls by remember { mutableStateOf(false) }
    val casting = view.phase != Phase.HOME
    val film = view.cast?.takeIf { !it.live && it.duration != null }
    LaunchedEffect(settings) { device.receiver.settingsChanged() }
    LaunchedEffect(asked) {
        controls = asked > 0
        delay(5_000)
        controls = false
    }
    LaunchedEffect(casting) { controls = false }
    BackHandler(casting || view.approval != null) {
        val approval = view.approval
        if (approval != null) device.receiver.answer(approval.id, allow = false, remember = false) else asked++
    }
    Display(
        view, settings, device.player, sky, device.receiver::screensShow, device.receiver::answer,
        Modifier.pointerInput(Unit) { detectTapGestures { asked = if (controls) 0 else asked + 1 } },
        world = staged(rememberWorld(view, settings)),
        codeAt = if (film != null) Alignment.TopEnd else Alignment.BottomEnd,
    ) {
        with(LocalMeasures.current) {
            Box(Modifier.fillMaxSize()) {
                val shown = controls && view.approval == null
                val fade = fadeIn(tween(200)) to fadeOut(tween(320))
                AnimatedVisibility(shown && !casting, Modifier.align(Alignment.TopEnd).padding(5.vmin), fade.first, fade.second) {
                    PaneButtons { PaneButton("Stop being a display", primary = false, onClick = onLeave) }
                }
                AnimatedVisibility(shown && casting, Modifier.align(Alignment.BottomStart).padding(4.vmin), fade.first, fade.second) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.vmin)) {
                        film?.let { Controls(it) }
                        PaneButtons {
                            if (film != null) PaneButton(if (film.paused) "Play" else "Pause", primary = true) {
                                device.receiver.togglePlay()
                                asked++
                            }
                            PaneButton("Stop", primary = film == null) { device.receiver.endCast() }
                        }
                    }
                }
            }
        }
    }
}
