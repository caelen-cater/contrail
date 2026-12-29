package sh.contrail.shared

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.contrail.shared.sky.Judge

class JudgeTest {
    @Test
    fun `the version of a WebView is read as its maker writes it`() {
        assertEquals(133, Judge.version("133.0.6943.137"))
        assertEquals("on a Fire TV", 150, Judge.version("150.amazon-webview-v150-7871-tv.7871.181.21"))
        assertEquals(0, Judge.version(null))
    }
}
