package sh.contrail.phone.ui

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.maxLengthTrim
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.byValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.type
import sh.contrail.shared.display.Code

/** The light that says where the next letter goes. */
@Composable
private fun Caret(high: Dp, modifier: Modifier = Modifier) {
    val beat = rememberInfiniteTransition(label = "caret")
    val alpha = if (LocalInspectionMode.current) remember { mutableFloatStateOf(1f) } else beat.animateFloat(1f, 1f, infiniteRepeatable(keyframes { durationMillis = 1100; 1f at 0; 1f at 549; 0f at 550; 0f at 1099 }, RepeatMode.Restart), label = "caret")
    Box(modifier.width(2.5.dp).height(high).graphicsLayer { this.alpha = alpha.value }.background(Tokens.Colour.signal))
}

/**
 * The place for a code. What is typed is set as the display sets it, in two groups with a trail between them, over a
 * field that shows nothing of its own.
 */
@Composable
internal fun CodeField(state: TextFieldState, code: TypedCode, wrong: Boolean, busy: Boolean, modifier: Modifier = Modifier, onDone: () -> Unit) {
    val paper = LocalPaper.current
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    BasicTextField(
        state,
        modifier.fillMaxWidth().semantics { contentDescription = "Code on the display" },
        readOnly = busy,
        inputTransformation = InputTransformation.maxLengthTrim(400),
        textStyle = TextStyle(color = Color.Transparent, fontSize = 1.sp),
        cursorBrush = SolidColor(Color.Transparent),
        interactionSource = touch,
        // A keyboard that finishes words would finish codes too.
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false, KeyboardType.Ascii, ImeAction.Go),
        onKeyboardAction = { onDone() },
        lineLimits = TextFieldLineLimits.SingleLine,
        decorator = { inner ->
            Column {
                BoxWithConstraints(Modifier.fillMaxWidth().height(62.dp), Alignment.CenterStart) {
                    // The field is there for the keyboard, and what it holds is drawn by us.
                    Box(Modifier.graphicsLayer { alpha = 0f }) { inner() }
                    val size = 44.dp
                    val room = maxWidth - 12.dp
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (code.chars.isNotEmpty()) Code(code.groups, size, if (busy) paper.soft else paper.text, room = room)
                        if (focused && !busy) Caret(size * .86f, Modifier.graphicsLayer { translationX = if (code.chars.isEmpty()) 0f else 5.dp.toPx() })
                    }
                }
                Box(Modifier.fillMaxWidth().height(3.dp).background(if (wrong) paper.problem else if (focused) Tokens.Colour.signal else paper.line))
            }
        },
    )
}

/** Two digits, each in a place of its own. The second one sends them. */
@Composable
internal fun NumberField(wrong: Boolean, busy: Boolean, modifier: Modifier = Modifier, onNumber: (String) -> Unit) {
    val paper = LocalPaper.current
    val state = rememberTextFieldState()
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        focus.requestFocus()
        snapshotFlow { state.text.toString() }.collect { if (it.length == 2) onNumber(it) }
    }
    LaunchedEffect(wrong) { if (wrong) state.clearText() }
    BasicTextField(
        state,
        modifier.focusRequester(focus).semantics { contentDescription = "Number on the display" },
        readOnly = busy,
        inputTransformation = InputTransformation.byValue { _, next -> next.filter(Char::isDigit).take(2) },
        textStyle = TextStyle(color = Color.Transparent, fontSize = 1.sp),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
        lineLimits = TextFieldLineLimits.SingleLine,
        decorator = { inner ->
            Box(Modifier.graphicsLayer { alpha = 0f }) { inner() }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                for (i in 0..1) {
                    val digit = state.text.getOrNull(i)
                    val next = i == state.text.length
                    Column(Modifier.width(58.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(Modifier.height(70.dp), Alignment.Center) {
                            if (digit != null) BasicText(digit.toString(), style = type(54.sp, if (busy) paper.soft else paper.text, 640, 112f, Cut.DISPLAY, line = 1.1))
                            else if (next) Caret(40.dp)
                        }
                        Box(Modifier.fillMaxWidth().height(3.dp).background(if (next) Tokens.Colour.signal else if (digit != null) paper.soft else paper.line))
                    }
                }
                Spacer(Modifier.height(1.dp))
            }
        },
    )
}
