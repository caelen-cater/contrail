package sh.contrail.shared.display

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlin.math.sin
import sh.contrail.engine.QrMatrix
import sh.contrail.shared.design.CAPITAL
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.capitals
import sh.contrail.shared.design.type

/**
 * A QR code drawn as trails: every run of dark squares along a row is one short trail with rounded ends, and the three
 * marks in its corners are round-cornered windows. The centre of every square keeps its colour, so it reads as far as
 * plain squares do. The light edge around it belongs to whoever puts it somewhere.
 */
@Composable
fun QrTrails(code: QrMatrix, colour: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.semantics { contentDescription = "QR code to share to this display" }.drawWithCache {
        val module = size.width / code.size
        // The gap between two rows is whole pixels, or the rows run into each other.
        val gap = max(1f, (module * .1f).roundToInt().toFloat()) / module
        val path = trails(code, module, bar = 1 - gap, top = (gap * module / 2).toInt() / module)
        onDrawBehind { drawPath(path, colour) }
    }) {}
}

private const val MARK = 7

private fun trails(code: QrMatrix, module: Float, bar: Float, top: Float): Path {
    val path = Path().apply { fillType = PathFillType.EvenOdd }
    val round = CornerRadius(.36f.coerceAtMost(bar / 2) * module)
    fun dark(x: Int, y: Int) = code.isDark(x, y) && !code.isMark(x, y)
    for (y in 0 until code.size) {
        var x = 0
        while (x < code.size) {
            if (!dark(x, y)) {
                x++
                continue
            }
            var end = x
            while (dark(end + 1, y)) end++
            path.addRoundRect(RoundRect(Rect(x * module, (y + top) * module, (end + 1) * module, (y + top + bar) * module), round))
            x = end + 1
        }
    }
    // A mark is found by its proportions, 1:1:3:1:1 across the middle. A window keeps them: only its corners give way.
    for ((x, y) in listOf(0 to 0, code.size - MARK to 0, 0 to code.size - MARK)) {
        val centre = Offset((x + 3.5f) * module, (y + 3.5f) * module)
        path.addPane(centre, 3.5 * module, 4.6)
        path.addPane(centre, 2.5 * module, 4.0)
        path.addPane(centre, 1.5 * module, 3.2)
    }
    return path
}

/** A superellipse: a window with no seam where the straight side turns into the corner. */
private fun Path.addPane(centre: Offset, half: Double, power: Double) {
    val steps = 96
    for (i in 0 until steps) {
        val turn = i * 2 * PI / steps
        val c = cos(turn)
        val s = sin(turn)
        val x = centre.x + (half * sign(c) * abs(c).pow(2 / power)).toFloat()
        val y = centre.y + (half * sign(s) * abs(s).pow(2 / power)).toFloat()
        if (i == 0) moveTo(x, y) else lineTo(x, y)
    }
    close()
}

/** A trail that gets wider towards its head, and a dot there: what stands between the groups of a code, and counts down. */
fun DrawScope.trail(from: Offset, to: Offset, thick: Float, dot: Float, colour: Color) {
    val path = Path().apply {
        moveTo(from.x, from.y)
        lineTo(to.x, to.y - thick / 2)
        lineTo(to.x, to.y + thick / 2)
        close()
    }
    drawPath(path, colour)
    drawCircle(Tokens.Colour.signal, dot / 2, to)
}

/**
 * A code as the whole product sets one: wide capitals, and between its groups a short trail with a dot at its head.
 * It fills [room] in as wide a cut of the letters as fits.
 */
@Composable
fun Code(groups: List<String>, size: Dp, colour: Color, modifier: Modifier = Modifier, room: Dp? = null, weight: Int = 640) {
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val style = remember(groups, size, colour, room) {
        val text = with(density) { size.toSp() }
        fun set(width: Float) = type(text, colour, weight, width, Cut.DISPLAY, spacing = .03)
        fun wide(width: Float) = groups.sumOf { measurer.measure(it, set(width)).size.width.toDouble() } + with(density) { size.toPx() } * DASH * (groups.size - 1)
        if (room == null || wide(WIDE) <= with(density) { room.toPx() }) return@remember set(WIDE)
        // Letters do not grow in a straight line, so the width is found by halving.
        var low = NARROW
        var high = WIDE
        repeat(6) {
            val middle = (low + high) / 2
            if (wide(middle) <= with(density) { room.toPx() }) low = middle else high = middle
        }
        set(low)
    }
    val spoken = groups.joinToString("").toList().joinToString(" ")
    Row(modifier.semantics(mergeDescendants = true) { contentDescription = spoken }, verticalAlignment = Alignment.CenterVertically) {
        groups.forEachIndexed { i, group ->
            if (i > 0) {
                Canvas(Modifier.padding(start = size * .1f, end = size * .17f).size(size * .6f, size * CAPITAL)) {
                    val middle = this.size.height / 2
                    val dot = size.toPx() * .235f
                    trail(Offset(0f, middle), Offset(this.size.width - dot / 2, middle), size.toPx() * .105f, dot, colour)
                }
            }
            BasicText(group, style = style, softWrap = false, maxLines = 1, modifier = Modifier.capitals(size))
        }
    }
}

private const val WIDE = 112f
private const val NARROW = 75f

/** What the dash between two groups takes, as a share of the size of the type. */
private const val DASH = .87
