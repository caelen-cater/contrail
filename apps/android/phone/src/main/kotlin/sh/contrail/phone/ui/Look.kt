package sh.contrail.phone.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.Mona
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.type

/** The colours of the card and of everything on it: paper by day, ink where the system is dark. */
@Immutable
class Paper(
    val dark: Boolean,
    val ground: Color,
    /** The edge of the card, which a dark one needs against a dark sky. */
    val edge: Color,
    val text: Color,
    val soft: Color,
    val line: Color,
    /** Behind something that can be typed in, and the part of a track that is still to come. */
    val hollow: Color,
    val problem: Color,
)

private val DAY = Paper(
    dark = false,
    ground = Tokens.Colour.hazeRaised,
    edge = Color.Transparent,
    text = Tokens.Colour.textOnHaze,
    soft = Tokens.Colour.textOnHazeSoft,
    line = Tokens.Colour.hazeLine.copy(alpha = .62f),
    hollow = Tokens.Colour.haze,
    // The token is made for large marks. Text in it needs a little more contrast.
    problem = Color.Black.copy(alpha = .16f).compositeOver(Tokens.Colour.bad),
)

private val NIGHT = Paper(
    dark = true,
    ground = Tokens.Colour.ink,
    edge = Tokens.Colour.inkLine.copy(alpha = .8f),
    text = Tokens.Colour.textOnInk,
    soft = Tokens.Colour.textOnInkSoft,
    line = Tokens.Colour.inkLine.copy(alpha = .8f),
    hollow = Tokens.Colour.inkRaised,
    problem = Color.White.copy(alpha = .55f).compositeOver(Tokens.Colour.bad),
)

val LocalPaper = staticCompositionLocalOf { DAY }

@Composable
fun Papered(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) = CompositionLocalProvider(LocalPaper provides if (dark) NIGHT else DAY, content = content)

/** The few kinds of type there are. */
object Kinds {
    fun title(colour: Color): TextStyle = type(27.sp, colour, 700, 112f, Cut.TEXT, line = 1.1)
    fun body(colour: Color): TextStyle = type(16.sp, colour, 430, 100f, Cut.LABEL, line = 1.42)
    fun button(colour: Color): TextStyle = type(18.sp, colour, 630, 107f, Cut.LABEL, line = 1.2)
    fun row(colour: Color): TextStyle = type(18.sp, colour, 580, 110f, Cut.LABEL, line = 1.22)
    fun label(colour: Color): TextStyle = type(14.sp, colour, 540, 102f, Cut.LABEL, line = 1.3)
    fun small(colour: Color): TextStyle = type(13.5.sp, colour, 460, 100f, Cut.LABEL, line = 1.4)

    /** For what is copied letter by letter. */
    fun address(colour: Color): TextStyle = small(colour).copy(fontFamily = Mona.mono(480), fontSize = 15.sp)
}
