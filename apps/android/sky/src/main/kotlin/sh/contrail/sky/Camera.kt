package sh.contrail.sky

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * The one camera of the scene: it stands on the ground and looks up, and it can turn on its heel
 * ([Heavens] says which way it looks). The horizon lies just above the bottom edge of the picture.
 *
 * Two sets of directions are in use. The camera's own: across to the right, up, and away from the
 * viewer. And the world's: east, up, north. Clouds and trails live on flat layers overhead, each one
 * unit up in its own measure, and a place on such a layer is written (east, north), so that it stays
 * where it is while the camera turns. Pictures are measured from 0 to 1, from the top left.
 */
internal object Camera {
    private const val TILT = 25.8 * PI / 180

    /** Half the height of the picture, one unit in front of the lens. */
    val HALF = tan(28 * PI / 180)
    val S = sin(TILT)
    val C = cos(TILT)

    /** How far up from the foot of the picture the horizon lies, as a share of its height. */
    val HORIZON = 0.5 - S / C / (2 * HALF)

    fun ray(x: Double, y: Double, aspect: Double): DoubleArray {
        val across = (2 * x - 1) * HALF * aspect
        val up = (1 - 2 * y) * HALF
        val d = doubleArrayOf(across, S + up * C, C - up * S)
        val length = sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2])
        return doubleArrayOf(d[0] / length, d[1] / length, d[2] / length)
    }

    /** A direction from a bearing (0 is straight ahead, positive to the right) and a height above the horizon, in radians. */
    fun towards(bearing: Double, height: Double) =
        doubleArrayOf(cos(height) * sin(bearing), sin(height), cos(height) * cos(bearing))

    /** Where a point of the picture meets a layer overhead, in the camera's own directions: across, and away. */
    fun onLayer(x: Double, y: Double, aspect: Double): DoubleArray {
        val d = ray(x, y, aspect)
        return doubleArrayOf(d[0] / d[1], d[2] / d[1])
    }

    // `turn` is (cosine, sine) of the bearing the camera looks along, counted from north through east.

    fun toWorld(across: Double, away: Double, turn: DoubleArray) =
        doubleArrayOf(across * turn[0] + away * turn[1], away * turn[0] - across * turn[1])

    fun toCamera(east: Double, north: Double, turn: DoubleArray) =
        doubleArrayOf(east * turn[0] - north * turn[1], east * turn[1] + north * turn[0])

    /** Where a place on a layer (the camera's own directions) lands in the picture, or nothing behind the camera. */
    fun layerSpot(across: Double, away: Double, aspect: Double): DoubleArray? {
        val depth = S + away * C
        if (depth < 1e-4) return null
        return doubleArrayOf(0.5 + across / depth / (2 * HALF * aspect), 0.5 - (C - away * S) / depth / (2 * HALF))
    }
}
