package sh.contrail.phone.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The line drawings of the product, on a field of 24 by 24. Those that the web sender has are its own
 * (`apps/web/src/ui/icons.ts`), and the others are drawn to stand beside them.
 */
enum class Icon(internal val lines: String = "", internal val solid: String = "", internal val dots: List<Pair<Float, Float>> = emptyList()) {
    /** Our own sign for casting: a display with the mark in its corner. */
    SEND("M3 8.5v-2A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v9a2.5 2.5 0 0 1-2.5 2.5h-3"),
    PHOTO("M5 4.5h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM4 17l5-5.5 4 4.5 2.5-2.5 4.5 4", dots = listOf(15.5f to 9f)),
    FILE("M7 3.5h6.5L19 9v9.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM13.3 3.8V9.2h5.4"),
    CAMERA("M4.5 6.500h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM15.5 10.8l6-3.3v9l-6-3.3"),
    LINK("M10 14a4 4 0 0 0 5.7 0l3.6-3.6a4 4 0 0 0-5.7-5.7L12.5 5.8M14 10a4 4 0 0 0-5.7 0l-3.6 3.600a4 4 0 0 0 5.7 5.7l1.1-1.1"),
    PLAY(solid = "M7 4.2v15.6L19.5 12z"),
    PAUSE(solid = "M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z"),
    STOP(solid = "M6.5 5h11A1.5 1.5 0 0 1 19 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 17.500v-11A1.5 1.5 0 0 1 6.5 5z"),
    LOUD("M4 9.5h3L11.5 5.5v13L7 14.5H4zM15 9.3a4 4 0 0 1 0 5.4M17.7 6.7a7.6 7.6 0 0 1 0 10.6"),
    MUTED("M4 9.5h3L11.5 5.5v13L7 14.5H4zM15.5 9.7l5 5M20.5 9.7l-5 5"),
    NEXT("M9 5l7 7-7 7"),
    BACK("M15 5l-7 7 7 7"),
    CLOSE("M6 6l12 12M18 6L6 18"),
    SCAN("M4 8.500V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.500V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.500M8.5 8.500h2.700v2.700H8.500zM15.5 8.500v3M8.5 15.500h3M15.5 15.500h.01"),
    KEYS("M5 6h14a2.5 2.5 0 0 1 2.5 2.500v7A2.5 2.5 0 0 1 19 18H5a2.5 2.5 0 0 1-2.5-2.500v-7A2.5 2.5 0 0 1 5 6zM8.5 14.500h7", dots = listOf(6.8f to 10f, 10.300f to 10f, 13.8f to 10f, 17.300f to 10f)),
    DISPLAY("M5 4.500h14a2 2 0 0 1 2 2V15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.500a2 2 0 0 1 2-2zM8.5 20.500h7"),
    SETTINGS("M4 7.500h8.500M17.5 7.500H20M4 16.500h2.500M11.5 16.500H20M15 5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM9 14a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"),
    TURN("M4 11a8 8 0 0 1 13.7-4.7L20 8.5M20 4v4.500h-4.500M20 13a8 8 0 0 1-13.7 4.700L4 15.500M4 20v-4.500h4.5"),
    TORCH("M13 3L6 13.500h5L10 21l8-11h-5.500z"),
    CHECK("M5 12.500l4.5 4.500L19 7.5"),
}

/** An icon says nothing by itself. The words next to it do. */
@Composable
fun Icon(icon: Icon, colour: Color, modifier: Modifier = Modifier, size: Dp = 24.dp, weight: Float = 1.9f) {
    val lines = remember(icon) { icon.lines.toPath() }
    val solid = remember(icon) { icon.solid.toPath() }
    Canvas(modifier.size(size)) {
        scale(this.size.width / 24, this.size.height / 24, Offset.Zero) {
            lines?.let { drawPath(it, colour, style = Stroke(weight, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
            solid?.let { drawPath(it, colour) }
            for ((x, y) in icon.dots) drawCircle(colour, weight * .68f, Offset(x, y))
            if (icon == Icon.SEND) mark(colour)
        }
    }
}

private fun String.toPath(): Path? = if (isEmpty()) null else PathParser().parsePathString(this).toPath()

/** The three streaks in the corner of [Icon.SEND]. */
private fun DrawScope.mark(colour: Color) = withTransform({
    translate(7.9f, 15.9f)
    rotate(-45f, Offset.Zero)
}) {
    val round = CornerRadius(.95f)
    drawRoundRect(colour, Offset(-2.3f, -3.95f), Size(6.3f, 1.9f), round)
    drawRoundRect(colour, Offset(-5.6f, -.95f), Size(11.2f, 1.9f), round)
    drawRoundRect(colour, Offset(-2.3f, 2.05f), Size(6.3f, 1.9f), round)
}

/** The mark with the name beside it (design/icons/contrail-logo.svg). */
@Composable
fun Logo(colour: Color, modifier: Modifier = Modifier, height: Dp = 25.dp) {
    val word = remember { WORD.toPath()!! }
    Canvas(modifier.size(height * 252 / 64, height)) {
        scale(size.width / 252, size.height / 64, Offset.Zero) {
            withTransform({
                scale(.32f, .32f, Offset.Zero)
                rotate(-45f, Offset(100f, 100f))
            }) {
                val round = CornerRadius(13f)
                drawRoundRect(colour, Offset(72f, 47f), Size(80f, 26f), round)
                drawRoundRect(colour, Offset(28f, 87f), Size(144f, 26f), round)
                drawRoundRect(colour, Offset(72f, 127f), Size(80f, 26f), round)
            }
            drawPath(word, colour)
        }
    }
}

private const val WORD = "M95.84 49.81Q91.2 49.81 87.64 47.68Q84.08 45.56 82.07 41.58Q80.06 37.61 80.06 32.05Q80.06 26.59 82.02 22.58Q83.98 18.57 87.55 16.38Q91.12 14.19 95.91 14.19Q102.43 14.19 1" +
    "06.04 17.43Q109.65 20.66 110.73 26.5L104.21 26.81Q103.58 23.45 101.52 21.54Q99.46 19.63 95.91 19.63Q93.01 19.63 90.91 21.15Q88.8 22.67 87.66 25.46Q86.52 28.25 86.52 32.05" +
    "Q86.52 35.89 87.68 38.65Q88.84 41.42 90.95 42.9Q93.05 44.37 95.88 44.37Q99.67 44.37 101.75 42.3Q103.83 40.22 104.38 36.58L110.92 36.89Q110.26 40.89 108.34 43.78Q106.42 46" +
    ".67 103.28 48.24Q100.15 49.81 95.84 49.81ZM125.32 49.62Q121.53 49.62 118.68 47.96Q115.84 46.31 114.28 43.29Q112.71 40.28 112.71 36.22Q112.71 32.14 114.28 29.15Q115.84 26." +
    "15 118.68 24.49Q121.53 22.83 125.32 22.83Q129.11 22.83 131.94 24.49Q134.76 26.15 136.33 29.15Q137.89 32.14 137.89 36.22Q137.89 40.28 136.33 43.29Q134.76 46.31 131.94 47.9" +
    "6Q129.11 49.62 125.32 49.62ZM125.32 44.64Q128.28 44.64 129.91 42.42Q131.54 40.2 131.54 36.22Q131.54 32.27 129.91 30.04Q128.28 27.8 125.32 27.8Q122.35 27.8 120.71 30.04Q11" +
    "9.07 32.27 119.07 36.22Q119.07 40.2 120.71 42.42Q122.35 44.64 125.32 44.64ZM141.24 49.04V23.41H146.79L147.03 30.6L146.28 30.3Q146.69 27.62 147.88 25.99Q149.07 24.35 150.8" +
    "1 23.59Q152.55 22.83 154.62 22.83Q157.45 22.83 159.38 24.07Q161.32 25.31 162.32 27.49Q163.32 29.68 163.32 32.56V49.04H157.18V34.53Q157.18 32.37 156.76 30.88Q156.35 29.39 " +
    "155.37 28.61Q154.39 27.82 152.74 27.82Q150.27 27.82 148.82 29.55Q147.38 31.27 147.38 34.53V49.04ZM178.4 49.04Q174.58 49.04 172.78 47.27Q170.98 45.51 170.98 41.71V17.4H177" +
    ".12V41.11Q177.12 42.92 177.9 43.6Q178.68 44.28 180.28 44.28H183.89V49.04ZM166.96 28.17V23.41H183.89V28.17ZM186.74 49.04V23.41H192.48L192.71 30.53L192.21 30.41Q192.79 26.7" +
    "2 194.39 25.06Q195.98 23.41 198.75 23.41H201.13V28.67H198.74Q196.76 28.67 195.47 29.25Q194.18 29.83 193.53 31.05Q192.88 32.28 192.88 34.28V49.04ZM211.85 49.62Q207.86 49.6" +
    "2 205.41 47.77Q202.95 45.93 202.95 42.63Q202.95 39.29 205.02 37.42Q207.08 35.56 211.28 34.74L219.8 33.08Q219.8 30.34 218.55 28.97Q217.3 27.59 214.87 27.59Q212.63 27.59 21" +
    "1.35 28.62Q210.08 29.64 209.64 31.58L203.39 31.26Q204.12 27.22 207.11 25.03Q210.09 22.83 214.87 22.83Q220.34 22.83 223.14 25.58Q225.95 28.33 225.95 33.47V42.81Q225.95 43." +
    "83 226.3 44.2Q226.65 44.57 227.37 44.57H228.18V49.04Q227.89 49.13 227.25 49.19Q226.61 49.25 225.96 49.25Q224.36 49.25 223.12 48.73Q221.88 48.2 221.18 46.95Q220.49 45.7 22" +
    "0.49 43.49L221.05 43.86Q220.64 45.55 219.38 46.86Q218.12 48.17 216.19 48.89Q214.26 49.62 211.85 49.62ZM213.12 45.14Q215.16 45.14 216.66 44.34Q218.15 43.54 218.98 42.08Q21" +
    "9.8 40.63 219.8 38.69V37.25L213.16 38.6Q211.12 39 210.22 39.85Q209.31 40.7 209.31 42.05Q209.31 43.52 210.3 44.33Q211.3 45.14 213.12 45.14ZM230.37 49.04V23.41H236.52V49.04" +
    "ZM230.26 19.98V14.55H236.63V19.98ZM247.51 49.04Q244.68 49.04 243.02 47.6Q241.36 46.16 241.36 42.97V14.96H247.51V42.35Q247.51 43.35 248 43.81Q248.5 44.28 249.42 44.28H251." +
    "3V49.04Z"
