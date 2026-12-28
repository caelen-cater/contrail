package sh.contrail.shared.media.sending

import android.content.Context
import org.webrtc.Camera2Capturer
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSink
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import sh.contrail.engine.Log

/** The camera of this device, the one at the back first. [broken] is called when the system takes it away. */
class CameraFeed(context: Context, media: SendingMedia, private val broken: (CameraFeed, String) -> Unit) : VideoFeed {
    private val rtc = media.rtc
    override val source: VideoSource = rtc.factory.createVideoSource(false)
    override val isScreen get() = false
    override val hasSound get() = false
    private val pictures = SurfaceTextureHelper.create("contrail-camera", rtc.egl.eglBaseContext)
    private val look: VideoTrack = rtc.factory.createVideoTrack("look", source)
    private val names = Camera2Enumerator(context).let { all -> all.deviceNames.sortedBy { if (all.isBackFacing(it)) 0 else 1 } }

    /** Whether there is another one to turn to. */
    val canFlip = names.size > 1
    private var closed = false

    private val camera: Camera2Capturer

    init {
        val name = names.firstOrNull() ?: throw NoCamera()
        camera = Camera2Capturer(context, name, object : CameraVideoCapturer.CameraEventsHandler {
            override fun onCameraError(error: String) = gone(error)
            override fun onCameraDisconnected() = gone("another app has the camera")
            override fun onCameraFreezed(error: String) = gone(error)
            override fun onCameraOpening(name: String) {}
            override fun onFirstFrameAvailable() {}
            override fun onCameraClosed() {}

            private fun gone(why: String) {
                Log.error("the camera: $why")
                if (!closed) broken(this@CameraFeed, why)
            }
        })
        camera.initialize(pictures, context, source.capturerObserver)
        camera.startCapture(WIDTH, HEIGHT, RATE)
    }

    /** Shows it on this device as well. */
    internal fun show(on: VideoSink) = look.addSink(on)

    internal fun hide(from: VideoSink) {
        if (!closed) look.removeSink(from)
    }

    /** Between front and back. */
    fun flip() {
        if (canFlip) camera.switchCamera(null)
    }

    override fun within(width: Int, height: Int, fps: Int): Pair<Int, Int> {
        source.adaptOutputFormat(minOf(WIDTH, width), minOf(HEIGHT, height), minOf(HEIGHT, height), minOf(WIDTH, width), minOf(fps, RATE))
        return minOf(WIDTH, width) to minOf(HEIGHT, height)
    }

    override fun again() {}

    override fun close() {
        if (closed) return
        closed = true
        rtc.later {
            camera.stopCapture()
            camera.dispose()
            look.dispose()
            pictures.dispose()
            source.dispose()
        }
    }

    class NoCamera : Exception("this device has no camera")

    private companion object {
        const val WIDTH = 1920
        const val HEIGHT = 1080
        const val RATE = 30
    }
}
