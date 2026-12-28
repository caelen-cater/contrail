package sh.contrail.phone.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import sh.contrail.shared.design.Tokens

internal val CARD = RoundedCornerShape(Tokens.Radius.large)
internal val KEY = RoundedCornerShape(Tokens.Radius.medium)

/** Room between the edge of the card and what is on it. */
internal val MARGIN = 22.dp

/** The card that everything stands on. There is one, low on the sky, as there is one on a display. */
@Composable
fun Card(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val paper = LocalPaper.current
    Column(
        modifier
            .dropShadow(CARD, Shadow(28.dp, Color(8, 18, 34).copy(alpha = if (paper.dark) .42f else .2f), offset = DpOffset(0.dp, 10.dp)))
            .clip(CARD)
            .background(paper.ground)
            .border(1.dp, paper.edge, CARD),
        content = content,
    )
}

/** Whether there is so little height, as on a phone on its side, that everything has to be smaller. */
val LocalLow = staticCompositionLocalOf { false }

@Composable
fun Title(text: String, modifier: Modifier = Modifier) {
    val style = Kinds.title(LocalPaper.current.text)
    BasicText(text, modifier.semantics { heading() }, style = if (LocalLow.current) style.copy(fontSize = style.fontSize * .8f) else style)
}

@Composable
fun Body(text: String, modifier: Modifier = Modifier, style: TextStyle = Kinds.body(LocalPaper.current.soft)) = BasicText(text, modifier, style = style)

/** What can be pressed gets a little darker under the finger, and nothing splashes. */
@Composable
internal fun Modifier.pressable(label: String? = null, role: Role = Role.Button, enabled: Boolean = true, shade: Boolean = true, onClick: () -> Unit): Modifier {
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val focused by touch.collectIsFocusedAsState()
    val amount by animateFloatAsState(if (pressed) 1f else if (focused) .7f else 0f, tween(Tokens.Motion.quick), label = "press")
    val ink = LocalPaper.current.text
    return drawBehind { if (shade && amount > 0f) drawRect(ink, alpha = .07f * amount) }
        .then(if (shade) Modifier else Modifier.graphicsLayer { alpha = 1f - .16f * amount })
        .clickable(touch, indication = null, enabled = enabled, role = role, onClick = onClick)
        .then(if (label != null) Modifier.semantics { contentDescription = label } else Modifier)
}

/** The one button that a card is about, in the light teal of the product. */
@Composable
fun BigButton(text: String, modifier: Modifier = Modifier, icon: Icon? = null, onClick: () -> Unit) {
    val ink = Tokens.Colour.textOnSignal
    Row(
        modifier.fillMaxWidth().pressable(shade = false, onClick = onClick).clip(KEY).background(Tokens.Colour.signal)
            .heightIn(min = if (LocalLow.current) 46.dp else 58.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(text, Modifier.weight(1f), style = Kinds.button(ink))
        if (icon != null) Icon(icon, ink, size = 26.dp)
    }
}

/** Ends what is on the display. The square is red, and the button as quiet as the others: it is there all the time. */
@Composable
fun StopButton(text: String, onClick: () -> Unit) = SecondButton(text, icon = Icon.STOP, tint = LocalPaper.current.problem, onClick = onClick)

/** Another way, drawn as an outline. */
@Composable
fun SecondButton(text: String, modifier: Modifier = Modifier, icon: Icon? = null, tint: Color? = null, onClick: () -> Unit) {
    val paper = LocalPaper.current
    Row(
        modifier.fillMaxWidth().clip(KEY).border(1.5.dp, paper.line, KEY).pressable(onClick = onClick).heightIn(min = if (LocalLow.current) 44.dp else 50.dp).padding(horizontal = 18.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, tint ?: paper.text, size = 20.dp)
            Spacer(Modifier.width(9.dp))
        }
        BasicText(text, style = Kinds.button(paper.text).copy(fontSize = Kinds.label(paper.text).fontSize * 1.14f, textAlign = TextAlign.Center))
    }
}

@Composable
fun Hair(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(LocalPaper.current.line))

/** One of a few small things side by side. */
class Cell(val icon: Icon, val text: String, val label: String = text, val onClick: () -> Unit)

/** Small things side by side, each a picture with a word under it, under a hairline. */
@Composable
fun Cells(modifier: Modifier = Modifier, cells: MutableList<Cell>.() -> Unit) = Column(modifier) {
    val paper = LocalPaper.current
    val label = Kinds.label(paper.text).copy(textAlign = TextAlign.Center)
    // Whoever has large letters gets larger ones here too, but only as large as four words side by side allow.
    val fitted = label.copy(fontSize = label.fontSize * minOf(1f, 1.3f / LocalDensity.current.fontScale))
    Hair()
    Row(Modifier.height(IntrinsicSize.Min)) {
        buildList(cells).forEachIndexed { i, cell ->
            if (i > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(paper.line))
            Column(
                Modifier.weight(1f).fillMaxHeight().pressable(cell.label, onClick = cell.onClick).heightIn(min = if (LocalLow.current) 60.dp else 78.dp).padding(horizontal = 4.dp, vertical = if (LocalLow.current) 8.dp else 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
            ) {
                Icon(cell.icon, paper.text, size = 24.dp)
                Spacer(Modifier.height(7.dp))
                BasicText(cell.text, style = fitted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** One of several things in a list, with something small at its end. */
@Composable
fun Line(text: String, modifier: Modifier = Modifier, value: String? = null, icon: Icon? = Icon.NEXT, label: String? = null, onClick: () -> Unit) {
    val paper = LocalPaper.current
    Row(
        modifier.fillMaxWidth().pressable(label, onClick = onClick).heightIn(min = 58.dp).padding(horizontal = MARGIN, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(text, Modifier.weight(1f), style = Kinds.row(paper.text), maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (value != null) {
            Spacer(Modifier.width(14.dp))
            BasicText(value, Modifier.widthIn(max = 170.dp), style = Kinds.label(paper.soft), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (icon != null) {
            Spacer(Modifier.width(10.dp))
            Icon(icon, if (icon == Icon.NEXT) paper.soft else paper.text, size = 20.dp)
        }
    }
}

/** Something that is on or off. */
@Composable
fun SwitchLine(text: String, on: Boolean, modifier: Modifier = Modifier, onChange: (Boolean) -> Unit) {
    val paper = LocalPaper.current
    val at by animateFloatAsState(if (on) 1f else 0f, tween(Tokens.Motion.base, easing = Tokens.Motion.easeOut), label = "switch")
    Row(
        modifier.fillMaxWidth().pressable(role = Role.Switch) { onChange(!on) }
            .semantics { toggleableState = ToggleableState(on) }
            .heightIn(min = 52.dp).padding(horizontal = MARGIN, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(text, Modifier.weight(1f), style = Kinds.body(paper.text))
        Spacer(Modifier.width(14.dp))
        Canvas(Modifier.size(46.dp, 28.dp)) {
            val high = size.height
            val round = CornerRadius(high / 2)
            drawRoundRect(if (paper.dark) paper.hollow else Tokens.Colour.hazeLine, cornerRadius = round)
            drawRoundRect(Tokens.Colour.signal, cornerRadius = round, alpha = at)
            drawCircle(if (paper.dark && at < .5f) paper.soft else Color.White, high / 2 - 3.dp.toPx(), Offset(high / 2 + (size.width - high) * at, high / 2))
        }
    }
}

/**
 * A line to drag along, from 0 to 1. While a finger is on it, it follows the finger and not [value]. [onChange] hears
 * every step of the way, and [onDone] the last.
 */
@Composable
fun Slider(value: Float, label: String, spoken: String, modifier: Modifier = Modifier, onChange: (Float) -> Unit = {}, onDone: (Float) -> Unit = {}) {
    val paper = LocalPaper.current
    var held by remember { mutableStateOf<Float?>(null) }
    val change by rememberUpdatedState(onChange)
    val done by rememberUpdatedState(onDone)
    Canvas(
        modifier.fillMaxWidth().height(44.dp)
            .semantics {
                contentDescription = label
                stateDescription = spoken
                progressBarRangeInfo = ProgressBarRangeInfo(value, 0f..1f)
                setProgress {
                    done(it.coerceIn(0f, 1f))
                    true
                }
            }
            .pointerInput(Unit) {
                val thumb = THUMB.toPx()
                fun at(x: Float) = ((x - thumb) / (size.width - 2 * thumb)).coerceIn(0f, 1f)
                awaitEachGesture {
                    val down = awaitFirstDown()
                    var x = down.position.x
                    held = at(x)
                    change(at(x))
                    awaitHorizontalTouchSlopOrCancellation(down.id) { moved, _ -> moved.consume() }?.let { moved ->
                        x = moved.position.x
                        held = at(x)
                        horizontalDrag(moved.id) {
                            x += it.positionChange().x
                            it.consume()
                            held = at(x)
                            change(at(x))
                        }
                    }
                    done(at(x))
                    held = null
                }
            },
    ) {
        val y = size.height / 2
        val thumb = THUMB.toPx()
        val head = thumb + (size.width - 2 * thumb) * (held ?: value).coerceIn(0f, 1f)
        val thick = 5.dp.toPx()
        drawLine(paper.line, Offset(thick / 2, y), Offset(size.width - thick / 2, y), thick, StrokeCap.Round)
        drawLine(paper.text, Offset(thick / 2, y), Offset(head, y), thick, StrokeCap.Round)
        drawCircle(paper.text, if (held != null) thumb * 1.25f else thumb, Offset(head, y))
    }
}

private val THUMB = 9.dp

/** One line to type in. */
@Composable
fun Field(state: TextFieldState, label: String, modifier: Modifier = Modifier, hint: String = "", style: TextStyle = Kinds.body(LocalPaper.current.text), options: KeyboardOptions = KeyboardOptions.Default, wrong: Boolean = false, onDone: () -> Unit) {
    val paper = LocalPaper.current
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    BasicTextField(
        state,
        modifier.fillMaxWidth().clip(KEY).background(paper.hollow)
            .border(1.5.dp, if (wrong) paper.problem else if (focused) Tokens.Colour.signal else Color.Transparent, KEY)
            .heightIn(min = 54.dp).semantics { contentDescription = label },
        textStyle = style,
        cursorBrush = SolidColor(Tokens.Colour.signal),
        interactionSource = touch,
        keyboardOptions = options,
        onKeyboardAction = { onDone() },
        lineLimits = TextFieldLineLimits.SingleLine,
        decorator = { inner ->
            Box(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), Alignment.CenterStart) {
                if (state.text.isEmpty() && hint.isNotEmpty()) BasicText(hint, style = style.copy(color = paper.soft.copy(alpha = .7f)), maxLines = 1)
                inner()
            }
        },
    )
}

/** A round place for a finger with nothing but an icon in it. */
@Composable
fun IconButton(icon: Icon, label: String, colour: Color, modifier: Modifier = Modifier, ground: Color = Color.Transparent, size: Dp = 44.dp, onClick: () -> Unit) = Box(
    modifier.size(size).clip(if (ground == Color.Transparent) RectangleShape else CircleShape).background(ground).pressable(label, shade = false, onClick = onClick),
    Alignment.Center,
) { Icon(icon, colour, size = size * .52f) }
