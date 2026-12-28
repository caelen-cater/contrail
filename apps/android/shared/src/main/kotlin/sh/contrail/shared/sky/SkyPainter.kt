package sh.contrail.shared.sky

import android.graphics.BitmapFactory
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.os.Process
import android.view.Surface
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.contrail.engine.Log
import sh.contrail.sky.Look
import sh.contrail.sky.Scene
import sh.contrail.sky.World

/**
 * Paints the sky, on a thread that has the graphics card to itself.
 *
 * Making the shaders takes a cheap television a second or two. So the thread and its shaders stay
 * while a cast hides the sky, and only the pictures are given back. All calls come from the main thread.
 */
class SkyPainter {
    private val seen = MutableStateFlow<Look?>(null)

    /** What the picture on the surface is like. Nothing while there is none. */
    val look: StateFlow<Look?> = seen.asStateFlow()

    private val broken = MutableStateFlow(false)

    /** Whether this device cannot paint the sky at all. */
    val failed: StateFlow<Boolean> = broken.asStateFlow()

    private val asked = LinkedBlockingQueue<(Easel) -> Unit>()
    private var thread: Thread? = null

    /** Called when there is a surface to paint on. */
    fun attach(surface: Surface, width: Int, height: Int) {
        if (broken.value) return
        if (thread == null) thread = Thread(::run, "contrail-sky").apply { start() }
        ask { it.attach(surface, width, height) }
    }

    fun resize(width: Int, height: Int) = ask { it.scene?.size(width, height) }

    /** Returns once nothing touches the surface any more. */
    fun detach() {
        if (thread == null) return
        val done = CountDownLatch(1)
        ask {
            it.detach()
            done.countDown()
        }
        if (!done.await(3, TimeUnit.SECONDS)) Log.error("the sky did not let go of its surface")
        seen.value = null
    }

    /** The place and the weather. */
    fun world(next: World) = ask {
        it.world = next
        it.scene?.world(next)
    }

    /** The glass in front of the sky, and where it leaves room for a low sun. */
    fun face(glass: List<Scene.Glass>, gap: Double) = ask {
        it.face = glass to gap
        it.scene?.face(glass, gap)
    }

    /**
     * Leaves the picture as it is while something else lies over the app, such as a question of the system. Where the
     * graphics card is slow, whoever asks needs all of it.
     */
    fun still(on: Boolean) = ask { it.still = on }

    fun close() {
        thread?.let { asked.put { easel -> easel.over = true } }
        thread = null
    }

    private fun ask(what: (Easel) -> Unit) = asked.put(what)

    private fun run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY)
        val easel = Easel()
        try {
            while (!easel.over) {
                val scene = easel.scene
                if (scene == null || !easel.painting || (easel.still && seen.value != null)) {
                    asked.take()(easel)
                    continue
                }
                val wait = scene.turn(easel::present)
                val next = if (wait > 0) asked.poll(wait, TimeUnit.MILLISECONDS) else asked.poll()
                next?.invoke(easel)
            }
        } catch (error: IllegalStateException) {
            Log.error("the sky cannot be painted here", error)
            broken.value = true
            easel.painting = false
            // Whoever waits for a surface to be let go of must not wait for ever.
            while (!easel.over) asked.take()(easel)
        } finally {
            easel.close()
        }
    }

    /** Everything that belongs to the thread. */
    private inner class Easel {
        var over = false
        var painting = false
        var still = false
        var scene: Scene? = null
        var world: World? = null
        var face: Pair<List<Scene.Glass>, Double>? = null
        private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
        private var context: EGLContext = EGL14.EGL_NO_CONTEXT
        private var config: EGLConfig? = null

        /** A picture of one pixel, which keeps the context alive while there is no surface. */
        private var spare: EGLSurface = EGL14.EGL_NO_SURFACE
        private var window: EGLSurface = EGL14.EGL_NO_SURFACE

        fun attach(surface: Surface, width: Int, height: Int) {
            if (broken.value) return
            if (context == EGL14.EGL_NO_CONTEXT) open()
            window = EGL14.eglCreateWindowSurface(display, config, surface, intArrayOf(EGL14.EGL_NONE), 0)
            if (window == EGL14.EGL_NO_SURFACE) return Log.error("the surface was gone before the sky came: ${EGL14.eglGetError()}")
            check(EGL14.eglMakeCurrent(display, window, window, context)) { "EGL has no context: ${EGL14.eglGetError()}" }
            val scene = scene ?: run {
                val gl = AndroidGl()
                val began = System.nanoTime()
                Scene(gl, { System.nanoTime() / 1e6 }, System::currentTimeMillis).also {
                    scene = it
                    moon(it)
                    val shaders = (System.nanoTime() - began) / 1_000_000
                    var told = false
                    it.onLook = { look ->
                        // This is what tells a television that is too slow for the sky from one that is not.
                        if (!told) Log.info("the sky: ${gl.renderer}, shaders in $shaders ms, first drawn with in ${it.firstStroke.toLong()} ms, painted after ${(System.nanoTime() - began) / 1_000_000} ms")
                        told = true
                        seen.value = look
                    }
                }
            }
            world?.let(scene::world)
            face?.let { (glass, gap) -> scene.face(glass, gap) }
            scene.size(width, height)
            scene.wake()
            painting = true
        }

        fun detach() {
            if (window == EGL14.EGL_NO_SURFACE) return
            painting = false
            scene?.sleep()
            EGL14.eglMakeCurrent(display, spare, spare, context)
            EGL14.eglDestroySurface(display, window)
            window = EGL14.EGL_NO_SURFACE
        }

        fun present() {
            if (!EGL14.eglSwapBuffers(display, window)) detach()
        }

        private fun open() {
            display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            val version = IntArray(2)
            check(EGL14.eglInitialize(display, version, 0, version, 1)) { "EGL does not start" }
            val wanted = intArrayOf(
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT or EGL14.EGL_PBUFFER_BIT,
                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_NONE,
            )
            val configs = arrayOfNulls<EGLConfig>(1)
            val count = IntArray(1)
            check(EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, count, 0) && count[0] > 0) { "EGL has no such picture" }
            config = configs[0]
            context = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
            check(context != EGL14.EGL_NO_CONTEXT) { "EGL has no context: ${EGL14.eglGetError()}" }
            spare = EGL14.eglCreatePbufferSurface(display, config, intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0)
        }

        fun close() {
            if (display == EGL14.EGL_NO_DISPLAY) return
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
            if (window != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, window)
            EGL14.eglDestroySurface(display, spare)
            EGL14.eglDestroyContext(display, context)
            EGL14.eglReleaseThread()
        }

        private fun moon(scene: Scene) {
            val bytes = Scene.moonPicture()
            val map = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return
            val pixels = ByteBuffer.allocateDirect(map.byteCount)
            map.copyPixelsToBuffer(pixels)
            pixels.flip()
            scene.moon(map.width, map.height, pixels)
            map.recycle()
        }
    }
}
