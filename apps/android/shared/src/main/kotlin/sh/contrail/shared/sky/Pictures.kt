package sh.contrail.shared.sky

import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.json.JSONArray
import sh.contrail.sky.Kind
import sh.contrail.sky.Look
import sh.contrail.sky.Moment
import sh.contrail.sky.Still
import sh.contrail.sky.Stills

/**
 * The sky as finished pictures: those of the receiver for Linux, which come with the app, mixed for the hour. It takes a
 * weak television a fifth of a second a few times an hour, and nothing in between.
 */
class Pictures(private val assets: AssetManager, private val pack: Pack = Pack.DISPLAY) {
    /** Which finished pictures. */
    enum class Pack(internal val folder: String) {
        /** Those of a display, for every weather and from two places. */
        DISPLAY("sky/stills"),

        /** The quiet skies of the page that sends, one set for upright screens and one for wide ones. */
        QUIET("sky/quiet"),
    }

    /** A sky that is ready to be shown. It is larger than the display by [MARGIN] on every side. */
    class Picture internal constructor(
        val image: ImageBitmap,
        /** The same, tiny and blurred, for glass in front of it. */
        val blurred: ImageBitmap,
        val look: Look,
        /** What it is made of. Two pictures of the same sort show the same clouds, only a little later. */
        internal val sort: String,
        internal val key: Any,
    )

    private data class Key(val shares: List<Pair<String, Int>>, val width: Int, val height: Int)

    private val display by lazy { read("${Pack.DISPLAY.folder}/list.js") }

    /** The list is a module of JavaScript for everyone else who shows these pictures, and JSON after its first two words. */
    private fun read(list: String): Stills {
        val rows = JSONArray(assets.open(list).bufferedReader().use { it.readText() }.let { it.substring(it.indexOf('[')) })
        return Stills(List(rows.length()) { i ->
            val row = rows.getJSONObject(i)
            Still(
                row.getString("file"), row.getString("view") == "above", Kind.entries.single { it.word == row.getString("weather") }, row.getDouble("height"),
                when (row.optString("side")) { "rising" -> Still.Side.RISING; "setting" -> Still.Side.SETTING; else -> null },
            )
        })
    }

    private fun mixture(moment: Moment, width: Int, height: Int): List<Pair<Still, Double>> = when (pack) {
        Pack.DISPLAY -> display.mixture(moment)
        Pack.QUIET -> quiet(if (height > width) "tall" else "wide").mixture(moment.copy(above = false, kind = Kind.FAIR))
    }

    /** The sky of a moment for a display of this size in pixels, or nothing if [last] still shows it. */
    fun paint(moment: Moment, width: Int, height: Int, last: Picture? = null): Picture? {
        val mixture = mixture(moment, width, height)
        val key = Key(mixture.map { (still, share) -> still.file to (share * 60).roundToInt() }, width, height)
        if (last?.key == key) return null
        val small = min(1f, LARGEST / max(width, height))
        fun size(of: Int) = max(2, ((of + 2 * MARGIN) * small).roundToInt())
        val whole = createBitmap(size(width), size(height))
        val canvas = Canvas(whole)
        canvas.drawColor(Color.BLACK)
        val paint = Paint(Paint.FILTER_BITMAP_FLAG).apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD) }
        var left = 255
        mixture.forEachIndexed { i, (still, share) ->
            val image = assets.open("${pack.folder}/${still.file}").use { BitmapFactory.decodeStream(it) } ?: throw IllegalStateException("${still.file} is no picture")
            paint.alpha = if (i == mixture.lastIndex) left else (255 * share).roundToInt().coerceAtMost(left)
            left -= paint.alpha
            // The foot of the picture is kept, and across an upright display the place where the low sun stands.
            val by = max(whole.width / image.width.toFloat(), whole.height / image.height.toFloat())
            val wide = image.width * by
            val high = image.height * by
            val at = (whole.width / 2f - wide * place(whole.width / whole.height.toFloat())).coerceIn(whole.width - wide, 0f)
            canvas.drawBitmap(image, null, RectF(at, whole.height - high, at + wide, whole.height.toFloat()), paint)
            image.recycle()
        }
        val look = looks(whole, moment.height)
        val blurred = blur(whole)
        // A copy that lives with the graphics card is drawn without another one being made for it.
        val shown = whole.copy(Bitmap.Config.HARDWARE, false)?.also { whole.recycle() } ?: whole
        return Picture(shown.asImageBitmap(), blurred.asImageBitmap(), look, "${moment.above} ${moment.kind} $width $height", key)
    }

    companion object {
        /** How far a picture can be moved without an edge coming in, in pixels of the display. */
        internal const val MARGIN = 8

        /** No picture shows more pixels than this along the longer side of the display. */
        private const val LARGEST = 1920f

        /** Where in the width of a picture the middle of the display is. */
        private fun place(aspect: Float): Float {
            val t = ((aspect - .8f) / .8f).coerceIn(0f, 1f)
            return .42f + .08f * t * t * (3 - 2 * t)
        }

        /** The skies of the page that sends, by the height of the sun in each (apps/web/tools/skies.mjs). The one in the evening light does for the morning as well. */
        private fun quiet(shape: String) = Stills(
            listOf(Triple("dawn", -3.7, Still.Side.RISING), Triple("day", 27.0, null), Triple("gold", 8.6, null), Triple("dusk", -3.7, Still.Side.SETTING), Triple("night", -30.0, null))
                .map { (name, height, side) -> Still("sky-$name-$shape.webp", false, Kind.FAIR, height, side) },
        )

        /** Halves a picture until it is about this wide or high. Each pixel of what is left has seen all of those it stands for. */
        private fun shrunk(from: Bitmap, longest: Int): Bitmap {
            var now = from
            while (max(now.width, now.height) >= longest * 2) {
                val next = now.scale(max(1, now.width / 2), max(1, now.height / 2))
                if (now !== from) now.recycle()
                now = next
            }
            return now
        }

        /** Reads what a picture is like from a copy as small as the one that the living sky reads. */
        internal fun looks(picture: Bitmap, sunHeight: Double): Look {
            val small = shrunk(picture, 64)
            val pixels = IntArray(small.width * small.height)
            small.getPixels(pixels, 0, small.width, 0, 0, small.width, small.height)
            return Look.of(pixels, small.width, small.height, sunHeight).also { if (small !== picture) small.recycle() }
        }

        /** How far frosted glass blurs, as a share of the shorter side. */
        private const val GLASS = .034

        private fun blur(picture: Bitmap): Bitmap {
            val small = shrunk(picture, 160)
            val width = small.width
            val height = small.height
            val pixels = IntArray(width * height)
            small.getPixels(pixels, 0, width, 0, 0, width, height)
            if (small !== picture) small.recycle()
            val far = GLASS * min(width, height)
            val reach = ceil(far * 2).toInt()
            val bell = FloatArray(2 * reach + 1) { exp(-(it - reach) * (it - reach) / (2 * far * far)).toFloat() }
            val all = bell.sum()
            val from = FloatArray(pixels.size * 3) { (pixels[it / 3] shr (16 - 8 * (it % 3)) and 255).toFloat() }
            val into = FloatArray(from.size)
            fun along(a: FloatArray, b: FloatArray, step: Int, line: Int, long: Int, count: Int) {
                for (row in 0 until count) for (i in 0 until long) for (c in 0..2) {
                    var sum = 0f
                    for (j in -reach..reach) sum += a[(row * line + (i + j).coerceIn(0, long - 1) * step) * 3 + c] * bell[j + reach]
                    b[(row * line + i * step) * 3 + c] = sum / all
                }
            }
            along(from, into, 1, width, width, height)
            along(into, from, width, 1, height, width)
            for (i in pixels.indices) pixels[i] = Color.rgb(from[i * 3].roundToInt(), from[i * 3 + 1].roundToInt(), from[i * 3 + 2].roundToInt())
            return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888)
        }
    }
}
