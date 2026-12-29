package sh.contrail.shared.sky

import android.animation.ValueAnimator
import android.app.ActivityManager
import android.content.Context
import android.content.pm.PackageInfo
import android.os.Build
import android.os.PowerManager
import android.webkit.WebView
import androidx.core.content.edit
import sh.contrail.engine.Log

/**
 * Whether this device is given the living sky. What can be told beforehand is asked here, and costs nothing. The rest is
 * found out by the page itself, behind a finished picture, and once a graphics card has turned out to be too slow this
 * remembers it, so that a television is not kept busy with the same question every evening.
 */
internal open class Judge(private val context: Context) {
    private val memory = context.getSharedPreferences("sky", Context.MODE_PRIVATE)
    private val power = context.getSystemService(PowerManager::class.java)
    private val activity = context.getSystemService(ActivityManager::class.java)

    /**
     * What speaks against a sky that moves just now: somebody who has asked for less motion or for a battery that lasts, the
     * heat, or a system that is about to end other apps. Android 14 and later no longer tell an app on the display of
     * that, so it has to be asked.
     */
    open fun notNow(): String? = when {
        !ValueAnimator.areAnimatorsEnabled() -> "animations are switched off"
        power.isPowerSaveMode -> "the battery is being saved"
        Build.VERSION.SDK_INT >= 29 && power.currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE -> "the device is too hot"
        ActivityManager.MemoryInfo().also(activity::getMemoryInfo).let { it.lowMemory || it.availMem < it.threshold * 5 / 4 } -> "the device is short of memory"
        else -> null
    }

    /** Why there will be no living sky here, or nothing. */
    open fun never(): String? {
        val total = ActivityManager.MemoryInfo().also(activity::getMemoryInfo).totalMem / MEGABYTE
        if (activity.isLowRamDevice || total < ENOUGH) return "it has $total MB of memory"
        if (activity.deviceConfigurationInfo.reqGlEsVersion < 0x30000) return "it has no OpenGL ES 3"
        val browser = browser() ?: return "it has no WebView"
        val version = version(browser.versionName)
        if (version < MODERN) return "its WebView is version $version"
        if (memory.getString(FOUND, null) == mark(browser)) return "it was too slow when it was tried"
        return null
    }

    /** The graphics card cannot keep up. That holds until the app or the WebView is another one. */
    open fun tooSlow() {
        val browser = browser() ?: return
        memory.edit { putString(FOUND, mark(browser)) }
    }

    /** What the system draws pages with. Some televisions have it switched off, or say so by failing. */
    private fun browser(): PackageInfo? = try {
        WebView.getCurrentWebViewPackage()
    } catch (error: RuntimeException) {
        Log.error("the WebView cannot be asked", error)
        null
    }

    /** This app as it was installed last, with this WebView. */
    private fun mark(browser: PackageInfo) =
        "${context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime} ${browser.packageName} ${browser.versionName}"

    companion object {
        private const val FOUND = "too slow with"
        private const val MEGABYTE = 1_048_576L

        /** Devices sold as having 3 GB say 2.7 and more. The sky takes some 200 MB of the graphics card's, which here is the same memory, and its process 100 more. */
        private const val ENOUGH = 2_600L

        /** The engine is written for browsers from early 2022 on. */
        internal const val MODERN = 99

        /** The first number, whatever the maker writes around it: `150.0.7871.181`, or `150.amazon-webview-v150-7871-tv.7871.181.21`. */
        internal fun version(name: String?): Int = Regex("""\d+""").find(name.orEmpty())?.value?.toInt() ?: 0
    }
}
