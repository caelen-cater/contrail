package sh.contrail.phone.ui

import androidx.camera.compose.CameraXViewfinder
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceRequest
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.viewfinder.core.ImplementationMode
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import sh.contrail.engine.Log

@Composable
internal fun ScanCard(mayScan: Boolean, stray: Boolean, hands: Hands, onPage: (Page) -> Unit) {
    Column(Modifier.padding(start = MARGIN, end = MARGIN, top = 24.dp, bottom = MARGIN)) {
        Title(if (mayScan) "Scan the display" else "No camera")
        Spacer(Modifier.height(8.dp))
        Body(
            when {
                !mayScan -> "Contrail may not use the camera of this device. You can allow it in the settings, or type the code instead."
                stray -> "That QR code belongs to something else. The one of a display is on a card, low on its right."
                else -> "Its code is on a card, low on the right."
            },
        )
        Spacer(Modifier.height(18.dp))
        if (!mayScan) {
            BigButton("Open the settings", onClick = hands::systemSettings)
            Spacer(Modifier.height(10.dp))
        }
        SecondButton("Type the code", icon = Icon.KEYS) { onPage(Page.CODE) }
    }
}

/**
 * The camera, looking for the code of a display. It is read here, with ZXing: nothing leaves the phone and nothing of
 * Google's is needed. [onFound] hears whatever a QR code says, once for each new one.
 */
@Composable
fun Scanner(onFound: (String) -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val found by rememberUpdatedState(onFound)
    val requests = remember { MutableStateFlow<SurfaceRequest?>(null) }
    var request by remember { mutableStateOf<SurfaceRequest?>(null) }
    LaunchedEffect(Unit) { requests.collect { request = it } }
    LaunchedEffect(owner) {
        val cameras = try {
            ProcessCameraProvider.awaitInstance(context)
        } catch (error: Exception) {
            return@LaunchedEffect Log.error("there is no camera to scan with", error)
        }
        val preview = Preview.Builder().build().apply { setSurfaceProvider { requests.value = it } }
        val thread = Executors.newSingleThreadExecutor()
        val look = ImageAnalysis.Builder()
            // A code across the room has few pixels. More than this takes an older phone too long.
            .setResolutionSelector(ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(android.util.Size(1920, 1080), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER)).build())
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build().apply {
                val reader = CodeReader()
                setAnalyzer(thread) { image -> reader.read(image)?.let(found) }
            }
        try {
            val back = if (cameras.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
            cameras.bindToLifecycle(owner, back, preview, look)
            awaitCancellation()
        } catch (error: IllegalArgumentException) {
            Log.error("this camera cannot scan", error)
        } finally {
            cameras.unbindAll()
            thread.shutdown()
        }
    }
    Box(modifier.fillMaxSize().background(Color.Black)) {
        request?.let { CameraXViewfinder(it, Modifier.fillMaxSize(), ImplementationMode.EMBEDDED) }
        Frame()
    }
}

/** Reads QR codes in the pictures of a camera. It belongs to one thread. */
internal class CodeReader {
    private val reader = QRCodeReader()
    private val hints = mapOf(DecodeHintType.TRY_HARDER to true, DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE))
    private var last: String? = null
    private var bytes = ByteArray(0)
    private var count = 0

    fun read(image: ImageProxy): String? = image.use {
        val plane = it.planes[0]
        val buffer = plane.buffer
        if (bytes.size < buffer.remaining()) bytes = ByteArray(buffer.remaining())
        buffer.get(bytes, 0, buffer.remaining())
        decode(bytes, plane.rowStride, it.width, it.height)?.takeIf { text -> text != last }?.also { text -> last = text }
    }

    /** What a QR code somewhere in this picture says. */
    fun decode(light: ByteArray, stride: Int, width: Int, height: Int): String? {
        val source = PlanarYUVLuminanceSource(light, stride, height, 0, 0, minOf(width, stride), height, false)
        // A display is brighter than the room around it. The two ways to tell light from dark fail in different rooms, so they take turns.
        val picture = BinaryBitmap(if (count++ % 2 == 0) HybridBinarizer(source) else GlobalHistogramBinarizer(source))
        return try {
            reader.decode(picture, hints).text
        } catch (_: NotFoundException) {
            null
        } catch (_: ReaderException) {
            null
        } finally {
            reader.reset()
        }
    }
}

/** Four corners that say where to hold the code. Around them the picture is a little darker. */
@Composable
internal fun Frame() = Canvas(Modifier.fillMaxSize()) {
    val side = minOf(size.width * .66f, size.height * .4f, 300.dp.toPx())
    val high = if (size.height > size.width) size.height * .33f else size.height / 2
    val across = if (size.height > size.width) size.width / 2 else size.width * .32f
    val window = Rect(Offset(across - side / 2, high - side / 2), Size(side, side))
    val round = CornerRadius(26.dp.toPx())
    val shade = Path().apply {
        fillType = PathFillType.EvenOdd
        addRect(Rect(Offset.Zero, size))
        addRoundRect(RoundRect(window, round))
    }
    drawPath(shade, Color.Black.copy(alpha = .42f))
    val outline = Path().apply { addRoundRect(RoundRect(window, round)) }
    val measure = PathMeasure().apply { setPath(outline, true) }
    // The outline begins at the left of the top edge. A corner is as long as its curve and a little of both sides.
    val straight = side - 2 * round.x
    val curve = (measure.length - 4 * straight) / 4
    val arm = 16.dp.toPx()
    for (i in 0..3) {
        val from = i * (straight + curve) + straight - arm
        val piece = Path()
        measure.getSegment(from, from + curve + 2 * arm, piece, true)
        if (from + curve + 2 * arm > measure.length) measure.getSegment(0f, from + curve + 2 * arm - measure.length, piece, true)
        drawPath(piece, Color.White, style = Stroke(4.dp.toPx(), cap = StrokeCap.Round))
    }
}
