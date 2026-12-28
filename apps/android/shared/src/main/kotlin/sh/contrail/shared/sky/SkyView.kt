package sh.contrail.shared.sky

import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import sh.contrail.sky.Scene
import sh.contrail.sky.World

/** The sky, over the whole display and behind everything that is drawn on it. */
@Composable
fun SkyView(painter: SkyPainter, world: World, modifier: Modifier = Modifier) {
    val failed by painter.failed.collectAsStateWithLifecycle()
    LaunchedEffect(world) { painter.world(world) }
    if (failed) return Backdrop(world, modifier)
    AndroidView(
        factory = { context ->
            SurfaceView(context).apply {
                holder.addCallback(object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) {}
                    private var there = false
                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                        if (there) painter.resize(width, height) else painter.attach(holder.surface, width, height)
                        there = true
                    }

                    override fun surfaceDestroyed(holder: SurfaceHolder) {
                        painter.detach()
                        there = false
                    }
                })
                // Over the video, whose view is already there while the sky still fades out.
                setZOrderMediaOverlay(true)
            }
        },
        modifier = modifier.fillMaxSize(),
    )
    // A slow device takes seconds over its first sky. The colours of the hour stand in for it, and it comes in over them.
    val look by painter.look.collectAsStateWithLifecycle()
    val stand by animateFloatAsState(if (look == null) 1f else 0f, tween(600, easing = LinearEasing), label = "stand-in")
    if (stand > 0f) Backdrop(world, modifier.graphicsLayer { alpha = stand })
}

/** The colours of the hour and nothing else, where the sky cannot be painted. */
@Composable
private fun Backdrop(world: World, modifier: Modifier) {
    val colours = remember(world) { Scene.backdrop(world.copy(now = System.currentTimeMillis())).map { Color(it[0].toFloat(), it[1].toFloat(), it[2].toFloat()) } }
    val (low, haze, middle, high, zenith) = colours
    Box(modifier.fillMaxSize().background(Brush.verticalGradient(0f to zenith, .36f to high, .61f to middle, .83f to haze, 1f to low)))
}
