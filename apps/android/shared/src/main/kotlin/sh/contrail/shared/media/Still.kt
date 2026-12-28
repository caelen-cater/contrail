package sh.contrail.shared.media

import android.graphics.ImageDecoder
import android.graphics.drawable.Drawable
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import kotlin.concurrent.thread
import kotlin.math.min
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.contrail.engine.FailureKind
import sh.contrail.engine.MediaEvent
import sh.contrail.engine.PlayState
import sh.contrail.engine.Progress

/** One picture, turned the way its camera was held, and no larger in memory than the display is. */
internal class Still(origin: MediaOrigin, abilities: Abilities, private val report: (MediaEvent) -> Unit) {
    private val picture = MutableStateFlow<Drawable?>(null)
    val drawable: StateFlow<Drawable?> = picture.asStateFlow()

    @Volatile
    private var over = false

    init {
        report(MediaEvent.Playing(PlayState.LOADING, Progress()))
        thread(name = "contrail-picture") {
            try {
                val bytes = origin.open().use(::read)
                val decoded = ImageDecoder.decodeDrawable(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
                    val fit = min(abilities.screen.width / info.size.width.toDouble(), abilities.screen.height / info.size.height.toDouble())
                    if (fit < 1) decoder.setTargetSize((info.size.width * fit).toInt().coerceAtLeast(1), (info.size.height * fit).toInt().coerceAtLeast(1))
                }
                if (!over) picture.value = decoded
            } catch (error: ImageDecoder.DecodeException) {
                fail(FailureKind.FORMAT, error)
            } catch (error: IOException) {
                fail(FailureKind.LOAD, error)
            } catch (error: OutOfMemoryError) {
                fail(FailureKind.FORMAT, error)
            }
        }
    }

    /** Called when it is on the display. */
    fun shown() {
        if (over) return
        report(MediaEvent.FirstFrame)
        report(MediaEvent.Playing(PlayState.PLAYING, Progress()))
    }

    fun close() {
        over = true
    }

    private fun fail(kind: FailureKind, error: Throwable) {
        if (!over) report(MediaEvent.Failed(kind, error.message ?: error.javaClass.simpleName))
    }

    private fun read(stream: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (!over) {
            val read = stream.read(buffer)
            if (read < 0) break
            out.write(buffer, 0, read)
            report(MediaEvent.Data)
            if (out.size() > LARGEST) throw IOException("the picture is too large")
        }
        return out.toByteArray()
    }

    private companion object {
        const val LARGEST = 100 * 1024 * 1024
    }
}
