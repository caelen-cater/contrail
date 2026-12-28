package sh.contrail.shared.media

import android.content.Context
import android.hardware.display.DisplayManager
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.view.Display
import kotlin.math.max
import kotlin.math.min
import org.webrtc.HardwareVideoDecoderFactory
import sh.contrail.core.Capabilities
import sh.contrail.core.CastMode
import sh.contrail.core.ScreenSize
import sh.contrail.core.VideoCapability

/** What this device can show, as it says to senders. It lists only what its hardware decodes. */
class Abilities(context: Context) {
    val screen: ScreenSize = screen(context)

    /** Best first, and only what WebRTC can hand to the hardware. */
    val video: List<VideoCapability> = run {
        val usable = HardwareVideoDecoderFactory(null).supportedCodecs.map { it.name.lowercase() }.toSet()
        val able = CODECS.filter { (name) -> name in usable }.mapNotNull { (name, mime) -> hardware(name, mime) }
        if (able.any { it.codec == "h264" }) able else able + SOFTWARE
    }

    val capabilities = Capabilities(
        modes = listOf(CastMode.Url, CastMode.Mirror, CastMode.File),
        video = video,
        audio = listOf("opus"),
        mime = MIMES,
        screen = screen,
        volume = true,
    )

    /** The largest and fastest picture that a hardware decoder promises for a codec, of the sizes that screens have. */
    private fun hardware(name: String, mime: String): VideoCapability? {
        val able = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { !it.isEncoder && it.isHardware() }
            .mapNotNull { info -> info.supportedTypes.firstOrNull { it.equals(mime, ignoreCase = true) }?.let(info::getCapabilitiesForType)?.videoCapabilities }
        // Nobody can see more pixels than the screen has, and a sender would only spend its battery on them.
        val sizes = SIZES.filter { (width, _) -> width <= max(1920, max(screen.width, screen.height)) }
        for ((width, height) in sizes) for (fps in RATES) {
            if (able.any { it.areSizeAndRateSupported(width, height, fps.toDouble()) }) return VideoCapability(name, width, height, fps)
        }
        return null
    }

    private fun MediaCodecInfo.isHardware() = if (android.os.Build.VERSION.SDK_INT >= 29) {
        isHardwareAccelerated
    } else {
        SOFTWARE_NAMES.none { name.startsWith(it, ignoreCase = true) }
    }

    private fun screen(context: Context): ScreenSize {
        val mode = context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)?.mode
        val width = mode?.physicalWidth ?: 1920
        val height = mode?.physicalHeight ?: 1080
        return ScreenSize(max(width, height), min(width, height))
    }

    private companion object {
        val CODECS = listOf("av1" to "video/av01", "h265" to "video/hevc", "vp9" to "video/x-vnd.on2.vp9", "h264" to "video/avc", "vp8" to "video/x-vnd.on2.vp8")
        val SIZES = listOf(3840 to 2160, 1920 to 1080, 1280 to 720)
        val RATES = listOf(60, 30)

        /** Every Android decodes this much without help, though not for free. The protocol wants at least H.264. */
        val SOFTWARE = VideoCapability("h264", 1280, 720, 30)
        val SOFTWARE_NAMES = listOf("OMX.google.", "c2.android.", "c2.google.")

        /** What Media3 takes apart and the system decodes on every device of ours. */
        val MIMES = listOf(
            "video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/mp2t", "video/ogg",
            "application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "application/dash+xml",
            "audio/mp4", "audio/aac", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav", "audio/flac", "audio/webm",
            "image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp",
        )
    }
}
