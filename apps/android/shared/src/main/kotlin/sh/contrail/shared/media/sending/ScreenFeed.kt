package sh.contrail.shared.media.sending

import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Display
import android.view.Surface
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import org.webrtc.VideoSource
import sh.contrail.engine.Log

/**
 * This screen, or the one app that the person chose. The permission is good for one projection, and from Android 14 on the
 * projection for one virtual display. That one changes its size when the screen turns, when the app does, and when
 * another television wants another size.
 *
 * Before that, a virtual display that is given another shape may stretch what it shows, and so may a new one that comes
 * while the screen turns. So it is a square there, which never changes, and the screen is cut out of it.
 *
 * [ended] is called when the system ends it: its own button was pressed, or the screen was locked.
 */
class ScreenFeed(private val context: Context, media: SendingMedia, private val projection: MediaProjection, sound: Boolean, private val ended: (ScreenFeed) -> Unit) : VideoFeed {
    private val rtc = media.rtc
    private val main = Handler(Looper.getMainLooper())
    override val source: VideoSource = rtc.factory.createVideoSource(true)
    override val isScreen get() = true
    override val hasSound = sound && Build.VERSION.SDK_INT >= 29 && rtc.sound.open(projection)
    private val pictures: SurfaceTextureHelper = SurfaceTextureHelper.create("contrail-screen", rtc.egl.eglBaseContext)
    private val surface = Surface(pictures.surfaceTexture)
    private val screens = context.getSystemService(DisplayManager::class.java)
    private var display: VirtualDisplay? = null
    private var closed = false

    /** The size of the app that is filmed, when it is one, as the system says it. */
    private var part: Pair<Int, Int>? = null
    private var most = Triple(1920, 1080, 30)
    private var size = 0 to 0

    /** The size of the virtual display. */
    private var filmed = 0 to 0

    /** The screen on the square, and the size that it is sent in. */
    @Volatile
    private var cut: Pair<Sizes.Part, Pair<Int, Int>>? = null

    // The rest belongs to the thread of the pictures.
    private var gap = 0L
    private var lastAt = 0L
    private var waiting = false

    private val callback = object : MediaProjection.Callback() {
        override fun onStop() {
            Log.info("the system ended the sharing of the screen")
            if (!closed) ended(this@ScreenFeed)
        }

        override fun onCapturedContentResize(width: Int, height: Int) {
            part = width to height
            resize()
        }
    }

    private val turned = object : DisplayManager.DisplayListener {
        override fun onDisplayChanged(id: Int) {
            if (id == Display.DEFAULT_DISPLAY) resize()
        }

        override fun onDisplayAdded(id: Int) {}
        override fun onDisplayRemoved(id: Int) {}
    }

    init {
        projection.registerCallback(callback, main)
        screens.registerDisplayListener(turned, main)
    }

    @Synchronized
    override fun within(width: Int, height: Int, fps: Int): Pair<Int, Int> {
        most = Triple(width, height, fps)
        pictures.handler.post { gap = 1_000_000_000L / fps }
        resize()
        return size
    }

    @Synchronized
    private fun resize() {
        if (closed) return
        val (wide, high) = part ?: whole()
        val next = Sizes.fit(wide, high, most.first, most.second)
        if (next == size && display != null) return
        size = next
        val side = maxOf(most.first, most.second).coerceAtMost(maxOf(wide, high))
        if (Build.VERSION.SDK_INT < 34) cut = Sizes.inSquare(wide, high, side) to next
        film(if (Build.VERSION.SDK_INT >= 34) next else side to side)
        Log.info("the screen is $wide by $high, and is sent as ${next.first} by ${next.second}")
    }

    private fun film(next: Pair<Int, Int>) {
        if (next == filmed) return
        filmed = next
        val (width, height) = next
        val density = context.resources.configuration.densityDpi
        pictures.setTextureSize(width, height)
        val made = display
        if (made != null) return made.resize(width, height, density)
        display = projection.createVirtualDisplay("Contrail", width, height, density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, null)
        pictures.startListening(::picture)
        pictures.handler.postDelayed(idle, IDLE)
    }

    /** The screen as it is held now. */
    private fun whole(): Pair<Int, Int> {
        val screen = screens.getDisplay(Display.DEFAULT_DISPLAY)
        val mode = screen.mode
        val sideways = screen.rotation == Surface.ROTATION_90 || screen.rotation == Surface.ROTATION_270
        return if (sideways) mode.physicalHeight to mode.physicalWidth else mode.physicalWidth to mode.physicalHeight
    }

    private fun picture(frame: VideoFrame) {
        val now = System.nanoTime()
        // A phone may draw more pictures than the display takes. The last one before a pause still has to get there.
        if (now - lastAt < gap * 9 / 10) {
            if (!waiting) pictures.handler.postDelayed(late, (gap - (now - lastAt)) / 1_000_000 + 1)
            waiting = true
            return
        }
        lastAt = now
        // One that is sent again would carry the time of the first, and would be thrown away for that.
        val shown = cut?.let { (part, size) -> frame.buffer.cropAndScale(part.x, part.y, part.width, part.height, size.first, size.second) } ?: frame.buffer.apply { retain() }
        val stamped = VideoFrame(shown, frame.rotation, now)
        source.capturerObserver.onFrameCaptured(stamped)
        stamped.release()
    }

    private val late = Runnable {
        waiting = false
        pictures.forceFrame()
    }

    /** Android draws nothing while nothing moves, and a display that has lost a picture would keep half of it. */
    private val idle = object : Runnable {
        override fun run() {
            if (System.nanoTime() - lastAt > IDLE * 1_000_000) pictures.forceFrame()
            pictures.handler.postDelayed(this, IDLE)
        }
    }

    override fun again() = pictures.forceFrame()

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        val began = SystemClock.elapsedRealtime()
        screens.unregisterDisplayListener(turned)
        if (hasSound) rtc.sound.close()
        display?.release()
        projection.unregisterCallback(callback)
        projection.stop()
        pictures.handler.removeCallbacksAndMessages(null)
        rtc.later {
            pictures.stopListening()
            pictures.dispose()
            surface.release()
            source.dispose()
            Log.info("the screen was let go of in ${SystemClock.elapsedRealtime() - began} ms")
        }
    }

    private companion object {
        /** Milliseconds between two pictures of a screen on which nothing moves. */
        const val IDLE = 250L
    }
}
