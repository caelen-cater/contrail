package sh.contrail.phone.ui

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import java.io.InputStream
import java.nio.ByteBuffer
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.pow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import sh.contrail.engine.Log
import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.OutgoingFile
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.display.Ink
import sh.contrail.sky.Look

/** The photo that is on the display, or a picture from the film, where the display is on this screen. */
@Composable
internal fun FilePicture(file: OutgoingFile) {
    val picture by produceState<ImageBitmap?>(null, file) { value = withContext(Dispatchers.IO) { look(file) } }
    picture?.let { StillPicture(it) }
}

@Composable
internal fun StillPicture(picture: ImageBitmap) = BoxWithConstraints(Modifier.fillMaxSize()) {
    if (maxWidth >= 600.dp) Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
    // Below the name, and above most of the card.
    else Box(
        Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)).padding(top = 64.dp).fillMaxWidth().aspectRatio(max(picture.width / picture.height.toFloat(), .8f)),
        Alignment.Center,
    ) { Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit) }
}

private fun look(file: OutgoingFile): ImageBitmap? = try {
    if (file.mime?.startsWith("image/") == true) {
        val bytes = file.open(0).use(InputStream::readBytes)
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetSampleSize(max(1, max(info.size.width, info.size.height) / LARGEST))
        }
    } else {
        val film = MediaMetadataRetriever()
        try {
            film.setDataSource(Source(file))
            film.getScaledFrameAtTime(1_000_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, LARGEST, LARGEST)
        } finally {
            film.release()
        }
    }?.let(Bitmap::asImageBitmap)
} catch (error: Exception) {
    // The display may well be able to show it.
    Log.info("there is no picture of the file for this screen: ${error.javaClass.simpleName}")
    null
}

private class Source(private val file: OutgoingFile) : MediaDataSource() {
    override fun getSize() = file.size

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int = if (position >= file.size) -1 else file.open(position).use { it.read(buffer, offset, size) }

    override fun close() {}
}

private const val LARGEST = 1600

/**
 * What happens when something of ours arrives on the display: a point of light leaves the card, climbs across the sky
 * and leaves it at the top right, with two trails behind it, as in the mark.
 */
@Composable
internal fun Flight(content: Content?, look: Look) {
    var last by remember { mutableStateOf(content) }
    val way = remember { Animatable(1f) }
    val fade = remember { Animatable(0f) }
    LaunchedEffect(content) {
        val began = content != null && last == null
        last = content
        if (!began) return@LaunchedEffect
        fade.snapTo(1f)
        way.snapTo(0f)
        way.animateTo(1f, tween(900, easing = LinearEasing))
        fade.animateTo(0f, tween(1400))
    }
    if (fade.value <= 0f) return
    val ink = remember(look) { if (Ink.on(look, null).deep) Color.White else Ink.DARK }
    Canvas(Modifier.fillMaxSize()) { flight(way.value, fade.value, ink) }
}

/** One moment of the flight, from 0 to 1. */
internal fun DrawScope.flight(at: Float, alpha: Float, ink: Color) {
    val from = Offset(-.05f * size.width, size.height * .56f)
    val to = Offset(size.width * 1.06f, size.height * .1f)
    val bend = Offset(from.x + (to.x - from.x) * .62f, from.y + (to.y - from.y) * .16f)
    fun point(t: Float) = Offset(
        (1 - t).pow(2) * from.x + 2 * (1 - t) * t * bend.x + t * t * to.x,
        (1 - t).pow(2) * from.y + 2 * (1 - t) * t * bend.y + t * t * to.y,
    )
    // Faster and faster, like something that takes off.
    val head = at.pow(1.7f)
    val steps = 36
    val spread = 5.dp.toPx()
    clipRect {
        for (side in listOf(1f to .55f, -1f to .9f)) {
            val near = ArrayList<Offset>()
            val far = ArrayList<Offset>()
            for (i in 0..steps) {
                val t = head * i / steps
                val p = point(t)
                val q = point(t + .01f)
                val length = hypot(q.x - p.x, q.y - p.y).coerceAtLeast(.001f)
                val across = Offset(-(q.y - p.y) / length, (q.x - p.x) / length)
                // Nothing where it began, widest at the light.
                val grown = i / steps.toFloat()
                near += p + across * (side.first * grown * spread * .22f)
                far += p + across * (side.first * grown * spread)
            }
            drawPath(
                Path().apply {
                    near.forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) }
                    far.asReversed().forEach { lineTo(it.x, it.y) }
                    close()
                },
                ink, alpha = side.second * alpha,
            )
        }
        drawCircle(Tokens.Colour.signal, 7.dp.toPx(), point(head), alpha = alpha)
    }
}
