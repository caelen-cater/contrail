package sh.contrail.sky

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CropTest {
    @Test
    fun `a picture fills a display of any size, up to its edges`() {
        for ((wide, high) in listOf(1920 to 1080, 780 to 1688)) for (width in 200..2600 step 7) for (height in listOf(180, 270, 1000, 1080, 1096, 1217, 1600, 1920, 2296, 2416, 3136)) {
            val at = Crop.of(width, height, wide, high)
            val what = "$wide by $high on $width by $height: ${at.left}, ${at.top}, ${at.width}, ${at.height}"
            assertTrue(what, at.left <= 0 && at.top <= 0 && at.left + at.width >= width - .01f && at.top + at.height >= height - .01f)
            assertEquals(what, wide / high.toFloat(), at.width / at.height, .005f)
        }
        // The size on which the first try fell over, on a phone with Android 11.
        Crop.of(1080 + 16, 2280 + 16, 780, 1688)
    }

    @Test
    fun `an upright display sees the low sun, a wide one the middle, and both the foot`() {
        assertEquals(0f, Crop.of(1920, 1080, 1920, 1080).left, 0f)
        val upright = Crop.of(1080, 1920, 1920, 1080)
        assertEquals(.42f, (540 - upright.left) / upright.width, .001f)
        assertEquals(1920f, upright.top + upright.height, .01f)
    }
}
