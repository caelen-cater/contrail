package sh.contrail.shared.sky

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleStartEffect
import kotlin.math.roundToInt
import sh.contrail.sky.Look
import sh.contrail.sky.World

/**
 * The sky, over the whole display and behind everything that is drawn on it. A finished picture can be there all night: it
 * goes along with the [drift] of whatever else stands still, a few pixels every minute, to spare displays that burn in.
 */
@Composable
fun SkyView(stage: SkyStage, world: World, modifier: Modifier = Modifier, drift: () -> Offset = { Offset.Zero }) {
    LaunchedEffect(stage, world) { stage.world(world) }
    DisposableEffect(stage) {
        stage.show(true)
        onDispose { stage.show(false) }
    }
    LifecycleStartEffect(stage) {
        stage.front(true)
        onStopOrDispose { stage.front(false) }
    }
    Box(modifier.fillMaxSize().onSizeChanged { stage.size(it.width, it.height) }) {
        val window by stage.window.collectAsState()
        window?.let { window ->
            // The page begins to draw once it is on the screen. Whatever it does until it has something to show happens behind the picture.
            key(window) { AndroidView({ window.view }, Modifier.fillMaxSize()) }
        }
        val living by stage.living.collectAsState()
        val cover = stage.cover
        LaunchedEffect(living, window == null) {
            when {
                window == null -> cover.snapTo(1f)
                living -> {
                    cover.animateTo(0f, tween(OVER, easing = LinearEasing))
                    stage.uncovered()
                }
                else -> {
                    if (cover.value < 1f) cover.animateTo(1f, tween(BACK, easing = LinearEasing))
                    stage.covered()
                }
            }
        }
        if (cover.value > 0f) Finished(stage, drift, Modifier.graphicsLayer { alpha = cover.value })
    }
}

/** The finished pictures, and before the first one the colours of the hour. */
@Composable
private fun Finished(stage: SkyStage, drift: () -> Offset, modifier: Modifier) {
    val next by stage.picture.collectAsState()
    var before by remember { mutableStateOf<Pictures.Picture?>(null) }
    var now by remember { mutableStateOf<Pictures.Picture?>(null) }
    val coming = remember { Animatable(1f) }
    val since = remember { SystemClock.uptimeMillis() }
    LaunchedEffect(next) {
        val last = now
        now = next ?: return@LaunchedEffect
        val first = last == null
        // Where the first one takes its time, the colours of the hour have been seen, and it comes in over them.
        if (if (first) SystemClock.uptimeMillis() - since > SEEN else last.sort != next?.sort) {
            before = last
            coming.snapTo(0f)
        }
        // Another weather or another view comes in slowly. The same sky a minute later takes the place of the one before.
        if (coming.value < 1f) coming.animateTo(1f, tween(((if (first) BACK else OTHER) * (1 - coming.value)).roundToInt(), easing = LinearEasing))
        before = null
    }
    val guess = remember(stage) { stage.guess() }
    Canvas(modifier.fillMaxSize().background(remember(guess) { backdrop(guess) })) {
        val by = drift()
        before?.let { whole(it, by, 1f) }
        now?.let { whole(it, by, coming.value) }
    }
}

private fun DrawScope.whole(picture: Pictures.Picture, by: Offset, alpha: Float) = drawImage(
    picture.image, srcOffset = IntOffset.Zero, srcSize = IntSize(picture.image.width, picture.image.height),
    // Moved by whole pixels, it stays as sharp as it is.
    dstOffset = IntOffset(by.x.roundToInt() - Pictures.MARGIN, by.y.roundToInt() - Pictures.MARGIN),
    dstSize = IntSize(size.width.roundToInt() + 2 * Pictures.MARGIN, size.height.roundToInt() + 2 * Pictures.MARGIN), alpha = alpha, filterQuality = FilterQuality.Low,
)

/** The colours of the hour, for the moment before a picture is there. */
private fun backdrop(look: Look): Brush {
    fun colour(tone: Look.Tone, by: Float = 1f) = Color(tone.red.toFloat() * by, tone.green.toFloat() * by, tone.blue.toFloat() * by)
    return Brush.verticalGradient(0f to colour(look.top), .9f to colour(look.ground), .9f to colour(look.ground, .55f), 1f to colour(look.ground, .55f))
}

/** Milliseconds in which the living sky comes out from behind the picture, in which the picture comes back, and in which one picture takes the place of another. */
private const val OVER = 1_500
private const val BACK = 500
private const val OTHER = 6_000

/** So long after the screen came up the colours of the hour are there without the black over them. */
private const val SEEN = 1_500
