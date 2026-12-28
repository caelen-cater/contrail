package sh.contrail.shared.media.sending

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.webrtc.EglBase
import org.webrtc.EglRenderer
import org.webrtc.GlRectDrawer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink

/** What the camera sees, over the whole screen. */
@Composable
fun CameraPicture(feed: CameraFeed, media: SendingMedia, modifier: Modifier = Modifier) = AndroidView(
    factory = { FeedView(it, media.rtc.egl.eglBaseContext).also(feed::show) },
    modifier = modifier.fillMaxSize(),
    onRelease = {
        feed.hide(it)
        it.release()
    },
)

/** The pictures of a feed in a view that can fade and be covered like any other. WebRTC's own view is a hole in the window. */
@SuppressLint("ViewConstructor") // No layout file has it.
private class FeedView(context: Context, egl: EglBase.Context) : TextureView(context), TextureView.SurfaceTextureListener, VideoSink {
    private val renderer = EglRenderer("camera").apply { init(egl, EglBase.CONFIG_PLAIN, GlRectDrawer()) }

    init {
        surfaceTextureListener = this
    }

    override fun onFrame(frame: VideoFrame) = renderer.onFrame(frame)

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        renderer.createEglSurface(surface)
        onSurfaceTextureSizeChanged(surface, width, height)
    }

    /** What does not fit is cut off. */
    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = renderer.setLayoutAspectRatio(width / height.toFloat())

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        val gone = CountDownLatch(1)
        renderer.releaseEglSurface(gone::countDown)
        gone.await(1, TimeUnit.SECONDS)
        return true
    }

    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}

    fun release() = renderer.release()
}
