package sh.contrail.shared

import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Context
import android.os.Handler
import android.os.Looper
import kotlin.concurrent.thread

/**
 * Gives back to the system what nobody uses any more, a while after something large has gone. A film leaves what it had
 * loaded behind until somebody looks for it, and the part of a WebView that lives in the app keeps its stores for the
 * next page, although the page and its process are gone. A display that has nothing on would hold on to both for days.
 */
internal object Tidy {
    private val main = Handler(Looper.getMainLooper())
    private var next: Runnable? = null

    fun soon(context: Context) {
        val app = context.applicationContext as? Application ?: return
        next?.let(main::removeCallbacks)
        next = Runnable {
            // What the system says to an app that it would rather have the memory of. Everything that keeps stores listens.
            app.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
            thread(name = "tidy") { Runtime.getRuntime().gc() }
        }.also { main.postDelayed(it, AFTER) }
    }

    private const val AFTER = 5_000L
}
