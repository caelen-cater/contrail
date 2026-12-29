package sh.contrail.shared.media

import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.withTranslation
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.min
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer

/** The picture of a cast, as large as it fits, with nothing around it. What is behind it has to be black. */
@Composable
fun Picture(player: ReceivingPlayer, modifier: Modifier = Modifier) {
    val on by player.onScreen.collectAsStateWithLifecycle()
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        // Another cast gets a view of its own, or it would begin with the last picture of the one before.
        key(on) {
            when (val it = on) {
                is OnScreen.Nothing -> {}
                is OnScreen.Film -> FilmView(it.film)
                is OnScreen.Mirror -> MirrorView(it.mirror)
                is OnScreen.Still -> StillView(it.still)
            }
        }
    }
}

private fun Modifier.shaped(aspect: Float?) = if (aspect == null) fillMaxSize() else aspectRatio(aspect)

@Composable
private fun FilmView(film: Film) {
    val aspect by film.aspect.collectAsStateWithLifecycle()
    AndroidView(
        factory = { context -> SurfaceView(context).also(film::show) },
        modifier = Modifier.shaped(aspect),
        onRelease = film::hide,
    )
}

/**
 * A phone that is turned gets a view of its own for either way. A surface that is given two sizes in a row, one for the
 * picture and one for the place that is made for it, may stay at the first, and be stretched over the view for ever.
 */
@Composable
private fun MirrorView(mirror: Mirror) {
    val turns by mirror.turns.collectAsStateWithLifecycle()
    key(turns) { MirrorSurface(mirror, turns) }
}

@Composable
private fun MirrorSurface(mirror: Mirror, turn: Int) {
    val aspect by mirror.aspect.collectAsStateWithLifecycle()
    AndroidView(
        factory = { context ->
            SurfaceViewRenderer(context).apply {
                init(mirror.eglContext, object : RendererCommon.RendererEvents {
                    override fun onFirstFrameRendered() = mirror.shown()
                    override fun onFrameResolutionChanged(width: Int, height: Int, rotation: Int) {}
                })
                // Scaling a 720p picture up to a 4K display is work for the display, not for the graphics card.
                setEnableHardwareScaler(true)
                val view = this
                // The view listens too, and has done so for longer, which is why it hears of everything first.
                holder.addCallback(object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) {}
                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = mirror.ready(view, turn)
                    override fun surfaceDestroyed(holder: SurfaceHolder) {}
                })
            }
        },
        modifier = Modifier.shaped(aspect),
        onRelease = {
            mirror.gone(it)
            it.release()
        },
    )
}

@Composable
private fun StillView(still: Still) {
    val drawable by still.drawable.collectAsStateWithLifecycle()
    val it = drawable ?: return
    // An animated picture says when it has another frame, and the canvas looks at this number.
    val frame = remember(it) { mutableIntStateOf(0) }
    DisposableEffect(it) {
        val callback = object : Drawable.Callback {
            override fun invalidateDrawable(who: Drawable) {
                frame.intValue++
            }

            override fun scheduleDrawable(who: Drawable, what: Runnable, time: Long) {}
            override fun unscheduleDrawable(who: Drawable, what: Runnable) {}
        }
        it.callback = callback
        (it as? AnimatedImageDrawable)?.start()
        onDispose {
            (it as? AnimatedImageDrawable)?.stop()
            it.callback = null
        }
    }
    Canvas(Modifier.fillMaxSize()) {
        frame.intValue
        val scale = min(size.width / it.intrinsicWidth, size.height / it.intrinsicHeight)
        val width = it.intrinsicWidth * scale
        val height = it.intrinsicHeight * scale
        it.setBounds(0, 0, width.toInt(), height.toInt())
        drawIntoCanvas { canvas -> canvas.nativeCanvas.withTranslation((size.width - width) / 2, (size.height - height) / 2) { it.draw(this) } }
    }
    LaunchedEffect(still) {
        withFrameNanos { }
        withFrameNanos { still.shown() }
    }
}
