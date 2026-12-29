package sh.contrail.shared.display

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateOffsetAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import sh.contrail.engine.Phase
import sh.contrail.engine.Settings
import sh.contrail.engine.Shown
import sh.contrail.engine.View
import sh.contrail.engine.Weather
import sh.contrail.shared.design.Measured
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.media.Picture
import sh.contrail.shared.media.ReceivingPlayer
import sh.contrail.shared.sky.SkyStage
import sh.contrail.shared.sky.SkyView
import sh.contrail.sky.Outlook
import sh.contrail.sky.World

/**
 * Everything a display shows: the home screen, a cast, and what is asked over either.
 *
 * What people see is one of three things: home, black, or the cast. Every way between two of them goes through black,
 * because that is where the video can be put in place or taken away without anyone noticing. [onShown] hears after each
 * step which one it is now.
 *
 * [over] is what the app puts on top, such as the controls of a remote, and [codeAt] the corner that it leaves to the
 * small code, or nothing if it leaves none. [now] stops the clock, for a picture.
 */
@Composable
fun Display(
    view: View,
    settings: Settings,
    player: ReceivingPlayer,
    sky: SkyStage,
    onShown: (Shown) -> Unit,
    onAnswer: (prompt: Long, allow: Boolean, remember: Boolean) -> Unit,
    modifier: Modifier = Modifier,
    world: World = rememberWorld(view, settings),
    now: Long? = null,
    codeAt: Alignment? = Alignment.BottomEnd,
    over: @Composable () -> Unit = {},
) = Measured {
    val latest by rememberUpdatedState(view)
    val told by rememberUpdatedState(onShown)
    val black = remember { Animatable(1f) }
    val motion = remember { FaceMotion() }
    var shown by remember { mutableStateOf<Shown?>(null) }
    // The home screen is there only while it can be seen, which gives its memory to the cast.
    var home by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        while (true) {
            val goal = snapshotFlow { latest.phase.wants }.first { it != shown }
            val next = if (shown == Shown.BLACK || (shown == null && goal != Shown.CAST)) goal else Shown.BLACK
            when {
                next == Shown.HOME -> {
                    home = true
                    // The black lifts on a sky that is there, or on the colours of the hour where that takes too long.
                    withTimeoutOrNull(1_500) { snapshotFlow { sky.look.value != null }.first { it } }
                    coroutineScope {
                        launch { black.animateTo(0f, tween(Tokens.Motion.arrive, easing = LinearEasing)) }
                        launch { motion.enter() }
                    }
                }
                next == Shown.BLACK && shown == Shown.HOME -> {
                    coroutineScope {
                        launch { motion.leave() }
                        launch { black.animateTo(1f, tween(Tokens.Motion.depart, easing = LinearEasing)) }
                    }
                    home = false
                }
                else -> black.animateTo(if (next == Shown.BLACK) 1f else 0f, tween(Tokens.Motion.base, easing = LinearEasing))
            }
            shown = next
            told(next)
        }
    }

    // What stands still is moved by a few pixels every minute or so, to spare displays that burn in.
    var step by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(70_000)
            step = (step + 1) % DRIFT.size
        }
    }
    val drift by animateOffsetAsState(DRIFT[step], tween(4_000, easing = LinearEasing), label = "drift")
    val drifting = Modifier.graphicsLayer {
        translationX = drift.x
        translationY = drift.y
    }

    Box(modifier.fillMaxSize().background(if (home) Color.Transparent else Color.Black)) {
        if (shown != Shown.HOME || view.phase != Phase.HOME) Picture(player)
        if (home) {
            SkyView(sky, world, drift = { drift })
            val look by sky.look.collectAsStateWithLifecycle()
            val living by sky.living.collectAsStateWithLifecycle()
            val picture by sky.picture.collectAsStateWithLifecycle()
            // Until there is a picture, the words wear what the hour will ask for.
            val guess = remember(world, look == null) { sky.guess() }
            Face(view, settings, look ?: guess, motion, drifting, now, moves = living, frost = picture?.blurred, { sky.cover.value }, { drift }, sky::panes)
        }
        Box(Modifier.fillMaxSize().drawBehind { if (black.value > 0f) drawRect(Color.Black, alpha = black.value) })

        val waiting = shown == Shown.BLACK && view.phase == Phase.STARTING && view.notice == null
        view.cast?.takeIf { waiting }?.let { CurtainLabel(if (it.soundOnly) it.title ?: it.by else it.by, Modifier.align(Alignment.Center)) }
        val coded = view.code && view.approval == null && view.notice == null
        for (corner in listOf(Alignment.BottomEnd, Alignment.TopEnd)) {
            AnimatedVisibility(coded && codeAt == corner, Modifier.align(corner).padding(4.vmin), enter = fadeIn(tween(260)), exit = fadeOut(tween(260))) {
                Corner(view.pairing, drifting)
            }
        }
        view.notice?.let { NoticePane(words(it), Modifier.align(Alignment.TopCenter).padding(6.vmin)) }
        over()
        view.approval?.let { Prompt(it, { allow, remember -> onAnswer(it.id, allow, remember) }) }
    }
}

private val DRIFT = listOf(Offset(0f, 0f), Offset(6f, 3f), Offset(3f, 8f), Offset(-5f, 5f), Offset(-7f, -2f), Offset(-2f, -7f), Offset(5f, -5f))

/** The place, the weather and the view, as the sky wants them. The time is its own. */
@Composable
fun rememberWorld(view: View, settings: Settings): World = remember(view.weather, settings.place, settings.view) { worldOf(view.weather, settings) }

fun worldOf(weather: Weather?, settings: Settings) = World(
    lat = settings.place?.lat,
    lon = settings.place?.lon,
    weather = weather?.run { World.Report(code, cloud, wind, windFrom.toDouble(), celsius, sky.low, sky.mid, sky.high, sky.sight, sky.depth, at) },
    outlook = Outlook.valueOf(settings.view.name),
)
