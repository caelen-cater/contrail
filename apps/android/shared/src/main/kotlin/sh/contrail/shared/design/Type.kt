package sh.contrail.shared.design

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.min
import kotlin.math.roundToInt
import sh.contrail.shared.R

/**
 * Which drawing of Mona Sans a kind of type uses. Left alone, the font would choose by the size in pixels, and a small
 * television would set the same page differently from a large one.
 */
object Cut {
    const val LABEL = 28f
    const val TEXT = 44f
    const val DISPLAY = 72f
    const val LARGEST = 100f
}

object Mona {
    private val made = ConcurrentHashMap<Triple<Int, Float, Float>, FontFamily>()

    /** Mona Sans, [width] per cent as wide as usual, in one of the drawings of [Cut]. */
    @OptIn(ExperimentalTextApi::class)
    fun sans(weight: Int, width: Float = 100f, cut: Float = Cut.TEXT): FontFamily = made.getOrPut(Triple(weight, width, cut)) {
        FontFamily(
            Font(
                R.font.mona_sans, FontWeight(weight),
                variationSettings = FontVariation.Settings(FontVariation.weight(weight), FontVariation.width(width), FontVariation.Setting("opsz", cut)),
            ),
        )
    }

    /** For what is copied letter by letter, such as an address with a port. */
    @OptIn(ExperimentalTextApi::class)
    fun mono(weight: Int): FontFamily = made.getOrPut(Triple(weight, 0f, 0f)) {
        FontFamily(Font(R.font.mona_sans_mono, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight))))
    }
}

/** Sizes as shares of the display: 100 [vmin] are its shorter side, whatever its size and whatever its owner reads letters at. */
@Stable
class Measures(private val shorter: Float, private val density: Density, /** A tablet or a phone that stands on its short side. */ val upright: Boolean = false) {
    val Number.vmin: Dp get() = with(density) { (toFloat() / 100 * shorter).toDp() }
    val Number.vminText: TextUnit get() = with(density) { (toFloat() / 100 * shorter).toSp() }
    val Number.vminPx: Float get() = toFloat() / 100 * shorter

    /** Whole pixels. */
    fun pixels(count: Int): Dp = with(density) { count.toDp() }
}

val LocalMeasures = staticCompositionLocalOf<Measures> { error("there is no display around this") }

@Composable
fun Measured(content: @Composable Measures.() -> Unit) {
    val size = LocalWindowInfo.current.containerSize
    val density = Density(LocalDensity.current.density, fontScale = 1f)
    val measures = remember(size, density.density) { Measures(min(size.width, size.height).toFloat(), density, size.height > size.width) }
    CompositionLocalProvider(LocalMeasures provides measures, LocalDensity provides density) { measures.content() }
}

/** One kind of type. [spacing] and [line] are shares of the size. */
fun type(size: TextUnit, colour: Color, weight: Int, width: Float = 100f, cut: Float = Cut.TEXT, spacing: Double = 0.0, line: Double = 1.0, halo: Pair<Color, Float>? = null) = TextStyle(
    color = colour,
    fontSize = size,
    fontWeight = FontWeight(weight),
    fontFamily = Mona.sans(weight, width, cut),
    letterSpacing = spacing.em,
    lineHeight = line.em,
    lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
    platformStyle = PlatformTextStyle(includeFontPadding = false),
    shadow = halo?.let { (shade, blur) -> Shadow(shade, Offset.Zero, blur) },
)

/** A capital of Mona Sans is this high, as a share of the size of its type. */
const val CAPITAL = .729f

/**
 * Boxes one line of type from the top of its capitals to its baseline, so that distances are between letters and not
 * between boxes.
 */
fun Modifier.capitals(size: Dp): Modifier = layout { measurable, constraints ->
    val line = measurable.measure(constraints.copy(minHeight = 0))
    val high = (size.toPx() * CAPITAL).roundToInt()
    layout(line.width, high) { line.place(0, high - line[FirstBaseline]) }
}
