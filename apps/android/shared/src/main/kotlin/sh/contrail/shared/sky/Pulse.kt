package sh.contrail.shared.sky

import android.os.Handler
import android.os.Looper
import android.view.Choreographer

/**
 * Whether the interface keeps up. The sky and the interface share one graphics card, and every small thing the
 * interface asks of it waits behind a strip of sky. So when its frames stay away, the sky waits.
 */
internal class Pulse {
    private val main = Handler(Looper.getMainLooper())

    @Volatile
    private var last = 0L

    @Volatile
    private var wanted = false
    private var turned = 0L

    // Only the main thread touches this one.
    private var beating = false
    private val beat = Choreographer.FrameCallback { beat() }

    private fun beat() {
        last = now()
        // Read once: the painter may change it at any moment.
        beating = wanted
        if (beating) Choreographer.getInstance().postFrameCallback(beat)
    }

    /**
     * Asked by the painter before each strip. The interface comes first, but a strip gets in now and then all the same:
     * whatever holds it up for so long may have nothing to do with the sky.
     */
    fun late(): Boolean {
        val now = now()
        if (!wanted) {
            wanted = true
            last = now
            turned = now
            main.post { if (!beating) beat() }
        }
        if (now - last > LATE && now - turned < PATIENCE) return true
        turned = now
        return false
    }

    /** There is nothing to paint for a while, so nobody has to count frames. */
    fun rest() {
        wanted = false
    }

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        /** Milliseconds without a frame. A display with 24 pictures a second needs 42 for each. */
        const val LATE = 100L
        const val PATIENCE = 1_000L
    }
}
