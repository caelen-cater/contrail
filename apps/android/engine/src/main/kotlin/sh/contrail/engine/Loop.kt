package sh.contrail.engine

import java.util.concurrent.Callable
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * One thread that owns an engine and everything it decides, so that there are no locks and no
 * surprises about order.
 *
 * [clock] is in milliseconds and has to run while the device sleeps: `SystemClock::elapsedRealtime`
 * on Android.
 */
class Loop(name: String, private val clock: () -> Long) {
    private val thread = ScheduledThreadPoolExecutor(
        1,
        { work -> Thread(work, name).apply { isDaemon = true } },
        ThreadPoolExecutor.DiscardPolicy(),
    ).apply { removeOnCancelPolicy = true }

    val now: Long get() = clock()

    fun post(work: () -> Unit) = thread.execute(guarded(work))

    /** Waits for the answer. Never call it from the loop itself. */
    fun <T> ask(work: () -> T): T = thread.submit(Callable(work)).get()

    /** Wakes whoever has it, once. Each engine on the loop has one of its own. */
    inner class Alarm {
        private var plan: ScheduledFuture<*>? = null

        /** Runs [work] at this time instead of whatever was planned before. Nothing cancels the plan. */
        fun set(time: Long?, work: () -> Unit) {
            plan?.cancel(false)
            plan = time?.let { thread.schedule(guarded(work), (it - now).coerceAtLeast(0), TimeUnit.MILLISECONDS) }
        }
    }

    /** Finishes what was posted, and then lets the thread go. */
    fun close() = thread.shutdown()

    /** An executor swallows what is thrown in it, and an engine that has stopped halfway should not go unnoticed. */
    private fun guarded(work: () -> Unit) = Runnable {
        try {
            work()
        } catch (error: Throwable) {
            Log.error("something failed on ${Thread.currentThread().name}", error)
        }
    }
}
