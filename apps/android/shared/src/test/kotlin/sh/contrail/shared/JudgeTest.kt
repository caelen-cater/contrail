package sh.contrail.shared

import android.app.ActivityManager
import android.app.Application
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import sh.contrail.shared.sky.Judge

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class JudgeTest {
    @Test
    fun `the version of a WebView is read as its maker writes it`() {
        assertEquals(133, Judge.version("133.0.6943.137"))
        assertEquals("on a Fire TV", 150, Judge.version("150.amazon-webview-v150-7871-tv.7871.181.21"))
        assertEquals(0, Judge.version(null))
    }

    /** Since Android 14 nobody tells an app on the display that memory is short, so the judge asks. */
    @Test
    fun `a device that is short of memory gets no sky that moves`() {
        val context = RuntimeEnvironment.getApplication()
        val judge = Judge(context)
        fun has(free: Long, low: Boolean = false) =
            shadowOf(context.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { availMem = free; threshold = 200_000_000; lowMemory = low })
        has(900_000_000)
        assertNull(judge.notNow())
        has(240_000_000)
        assertEquals("the device is short of memory", judge.notNow())
        has(900_000_000, low = true)
        assertEquals("the device is short of memory", judge.notNow())
    }
}
