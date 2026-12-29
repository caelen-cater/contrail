package sh.contrail.sky

import kotlin.math.max
import kotlin.math.min

/** Where a picture lies on a display that it fills, in pixels. What does not fit is cut off. */
class Crop private constructor(val left: Float, val top: Float, val width: Float, val height: Float) {
    companion object {
        /** The foot of the picture is kept, and across an upright display the place where the low sun stands. */
        fun of(width: Int, height: Int, pictureWidth: Int, pictureHeight: Int): Crop {
            val by = max(width / pictureWidth.toFloat(), height / pictureHeight.toFloat())
            // A picture that fits exactly must not end a hair before the edge, because of a rounding.
            val wide = max(width.toFloat(), pictureWidth * by)
            val high = max(height.toFloat(), pictureHeight * by)
            val middle = mix(0.42, 0.5, smooth(0.8, 1.6, width / height.toDouble())).toFloat()
            return Crop(min(0f, max(width - wide, width / 2f - wide * middle)), height - high, wide, high)
        }
    }
}
