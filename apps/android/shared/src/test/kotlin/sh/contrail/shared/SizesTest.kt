package sh.contrail.shared

import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.contrail.shared.media.sending.Sizes

class SizesTest {
    @Test
    fun `a screen is filmed within the limits, in its own shape, and in steps that encoders like`() {
        for ((wide, high) in listOf(1080 to 2400, 2400 to 1080, 1440 to 3120, 2560 to 1600, 1600 to 2560, 1920 to 1080, 720 to 1280, 2208 to 1840)) {
            val (width, height) = Sizes.fit(wide, high, 1920, 1080)
            assertTrue("$wide by $high became $width by $height", width <= 1920 && height <= 1080 && width % 16 == 0 && height % 16 == 0)
            assertTrue("$wide by $high lost its shape in $width by $height", abs(width / height.toDouble() / (wide / high.toDouble()) - 1) < .02)
            assertTrue("$wide by $high got small with $width by $height", maxOf(width / 1920.0, height / 1080.0, width / wide.toDouble()) > .8)
        }
        assertEquals("one that fits is left as it is", 1280 to 720, Sizes.fit(1280, 720, 1920, 1080))
    }

    @Test
    fun `a screen is found on a square however it is held`() {
        assertEquals(Sizes.Part(0, 506, 1920, 907), Sizes.inSquare(2280, 1080, 1920))
        assertEquals(Sizes.Part(506, 0, 907, 1920), Sizes.inSquare(1080, 2280, 1920))
        assertEquals(Sizes.Part(0, 0, 1200, 1200), Sizes.inSquare(1200, 1200, 1200))
    }
}
