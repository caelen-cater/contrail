package sh.contrail.tv

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.type
import sh.contrail.shared.display.Glass
import sh.contrail.shared.display.PaneButton
import sh.contrail.shared.display.PaneButtons

/** One page of the settings: a title, a sentence if it needs one, and lines to choose from. */
@Composable
internal fun PanelPage(title: String, about: String? = null, content: @Composable ColumnScope.() -> Unit) = with(LocalMeasures.current) {
    val state = rememberScrollState()
    Column(Modifier.fillMaxSize().padding(start = 3.vmin, end = 3.vmin, top = 5.vmin)) {
        Head(title, about)
        Spacer(Modifier.height(1.6.vmin))
        CompositionLocalProvider(LocalBringIntoViewSpec provides Clear(EDGE.vminPx)) {
            Column(Modifier.fading({ state.value }, { state.maxValue - state.value }).verticalScroll(state)) {
                Spacer(Modifier.height(1.vmin))
                content()
                Spacer(Modifier.height(4.vmin))
            }
        }
    }
}

/** How much of a page is seen through at either end while it goes on there, in hundredths of the display's shorter side. */
private const val EDGE = 9f

/** Shows that a page goes on beyond its edge, by [above] and [below] so many pixels. */
@Composable
private fun Modifier.fading(above: () -> Int, below: () -> Int): Modifier {
    val edge = with(LocalMeasures.current) { EDGE.vminPx }
    return graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        fun fade(pixels: Int, from: Float, to: Float) {
            val much = (pixels / edge).coerceIn(0f, 1f)
            if (much > 0f) drawRect(Brush.verticalGradient(0f to Color.Black.copy(alpha = 1f - much), 1f to Color.Black, startY = from, endY = to), blendMode = BlendMode.DstIn)
        }
        fade(above(), 0f, edge * .6f)
        fade(below(), size.height, size.height - edge)
    }
}

/** Moves a page just so far that what has the focus is clear of the [edge]s that fade. */
private class Clear(private val edge: Float) : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float = when {
        offset < edge -> offset - edge
        offset + size > containerSize - edge -> offset + size - (containerSize - edge)
        else -> 0f
    }
}

@Composable
private fun Head(title: String, about: String?) = with(LocalMeasures.current) {
    Column(Modifier.padding(horizontal = 2.4.vmin)) {
        BasicText(title, style = type(5.vminText, Glass.ink, 600, 110f, Cut.DISPLAY, line = 1.15), maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (about != null) {
            Spacer(Modifier.height(1.6.vmin))
            BasicText(about, style = type(2.7.vminText, Glass.soft, 430, 100f, Cut.LABEL, line = 1.45))
        }
    }
}

/** Something to choose with the remote. What has the focus lies on a lighter ground, and nothing else moves. */
@Composable
private fun Choosable(first: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, content: @Composable () -> Unit) = with(LocalMeasures.current) {
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    val focus = remember { FocusRequester() }
    Box(
        Modifier.fillMaxWidth().focusRequester(focus)
            .clip(RoundedCornerShape(2.vmin))
            .background(if (focused) Color.White.copy(alpha = .13f) else Color.Transparent)
            .clickable(touch, indication = null, role = Role.Button, onClick = onClick)
            .then(modifier)
            .padding(horizontal = 2.4.vmin, vertical = 1.85.vmin),
        Alignment.CenterStart,
    ) { content() }
    if (first) LaunchedEffect(Unit) { focus.requestFocus() }
}

@Composable
internal fun Line(title: String, value: String, first: Boolean = false, onClick: () -> Unit) = Choosable(first, onClick) {
    with(LocalMeasures.current) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Title(title, Modifier)
            Spacer(Modifier.width(3.vmin))
            BasicText(
                value, Modifier.weight(1f), style = type(2.9.vminText, Glass.soft, 440, 100f, Cut.LABEL, line = 1.25).copy(textAlign = TextAlign.End),
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun Title(text: String, modifier: Modifier) = with(LocalMeasures.current) {
    BasicText(text, modifier, style = type(3.2.vminText, Glass.ink, 520, 103f, Cut.TEXT, line = 1.25), maxLines = 2, overflow = TextOverflow.Ellipsis)
}

/** A title, with a line under it that says more. */
@Composable
private fun Words(title: String, about: String?, modifier: Modifier) = with(LocalMeasures.current) {
    Column(modifier) {
        Title(title, Modifier)
        if (about != null) {
            Spacer(Modifier.height(.4.vmin))
            BasicText(about, style = type(2.6.vminText, Glass.soft, 430, 100f, Cut.LABEL, line = 1.35))
        }
    }
}

@Composable
internal fun Gap() = with(LocalMeasures.current) { Spacer(Modifier.height(1.6.vmin)) }

/** Something that is on or off. */
@Composable
internal fun Switch(title: String, on: Boolean, first: Boolean = false, about: String? = null, onClick: () -> Unit) = with(LocalMeasures.current) {
    Choosable(first, onClick, Modifier.semantics { stateDescription = if (on) "On" else "Off" }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Words(title, about, Modifier.weight(1f))
            Spacer(Modifier.width(3.vmin))
            val at by animateDpAsState(if (on) 2.3.vmin else 0.vmin, tween(160), label = "switch")
            Canvas(Modifier.size(5.6.vmin, 3.3.vmin)) {
                val round = CornerRadius(size.height / 2)
                if (on) drawRoundRect(Tokens.Colour.signal, size = size, cornerRadius = round)
                else drawRoundRect(Glass.ink.copy(alpha = .38f), Offset(1f, 1f), Size(size.width - 2f, size.height - 2f), round, Stroke(.22.vminPx))
                val dot = size.height / 2
                drawCircle(if (on) Tokens.Colour.textOnSignal else Glass.ink.copy(alpha = .7f), dot * .56f, Offset(dot + at.toPx(), dot))
            }
        }
    }
}

/** One of several, with the dot of the product beside the one that counts. */
@Composable
internal fun Radio(title: String, about: String?, on: Boolean, first: Boolean = false, onClick: () -> Unit) = with(LocalMeasures.current) {
    Choosable(first, onClick, Modifier.semantics { stateDescription = if (on) "Chosen" else "Not chosen" }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Words(title, about, Modifier.weight(1f))
            Spacer(Modifier.width(3.vmin))
            Canvas(Modifier.size(2.6.vmin)) {
                val middle = Offset(size.width / 2, size.height / 2)
                if (on) drawCircle(Tokens.Colour.signal, size.width * .32f, middle)
                drawCircle(if (on) Tokens.Colour.signal else Glass.ink.copy(alpha = .38f), size.width * .46f, middle, style = Stroke(.22.vminPx))
            }
        }
    }
}

internal class Choice<T>(val value: T, val title: String, val about: String? = null)

@Composable
internal fun <T> ChoicePage(title: String, about: String?, chosen: T, choices: List<Choice<T>>, onChoose: (T) -> Unit) = PanelPage(title, about) {
    for (choice in choices) Radio(choice.title, choice.about, choice.value == chosen, first = choice.value == chosen) { onChoose(choice.value) }
}

/** Keeps the focus on a page that has nothing to choose, so that the keys of the remote stay here. */
@Composable
internal fun Nowhere() {
    val focus = remember { FocusRequester() }
    Box(Modifier.focusRequester(focus).focusable().size(LocalMeasures.current.run { 1.vmin }))
    LaunchedEffect(Unit) { focus.requestFocus() }
}

/**
 * A page that asks for a line of text. [save] gives back what is wrong with it, or nothing. Keyboards of televisions
 * cover a little less than the lower half, so what is there to say has to fit into three lines.
 */
@Composable
internal fun TextPage(
    title: String,
    about: String,
    before: String,
    example: String,
    note: String? = null,
    button: String = "Save",
    extra: Pair<String, () -> Unit>? = null,
    address: Boolean = false,
    save: (String) -> String?,
) = with(LocalMeasures.current) {
    val text = rememberTextFieldState(before)
    var wrong by remember { mutableStateOf<String?>(null) }
    val field = remember { FocusRequester() }
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    val done = { wrong = save(text.text.toString()) }
    // What was wrong with the last try says nothing about the next.
    LaunchedEffect(text) { snapshotFlow { text.text }.drop(1).collect { wrong = null } }
    Column(Modifier.fillMaxSize().padding(horizontal = 3.vmin, vertical = 5.vmin)) {
        Head(title, about)
        Spacer(Modifier.height(2.8.vmin))
        val round = RoundedCornerShape(2.vmin)
        val style = type(3.6.vminText, Glass.ink, 480, 100f, Cut.TEXT, line = 1.2)
        BasicTextField(
            text,
            Modifier.fillMaxWidth().padding(horizontal = 2.4.vmin).focusRequester(field),
            textStyle = style,
            lineLimits = TextFieldLineLimits.SingleLine,
            cursorBrush = SolidColor(Tokens.Colour.signal),
            interactionSource = touch,
            keyboardOptions = KeyboardOptions(
                capitalization = if (address) KeyboardCapitalization.None else KeyboardCapitalization.Words,
                autoCorrectEnabled = false,
                keyboardType = if (address) KeyboardType.Uri else KeyboardType.Text,
                imeAction = ImeAction.Done,
            ),
            onKeyboardAction = { done() },
            decorator = { inner ->
                Box(
                    Modifier.clip(round).background(Color.White.copy(alpha = if (focused) .13f else .07f))
                        .border(.28.vmin, if (focused) Tokens.Colour.signal else Color.Transparent, round)
                        .padding(horizontal = 2.4.vmin, vertical = 2.2.vmin),
                ) {
                    if (text.text.isEmpty()) BasicText(example, style = style.copy(color = Glass.ink.copy(alpha = .42f)), maxLines = 1)
                    inner()
                }
            },
        )
        (wrong ?: note)?.let {
            Spacer(Modifier.height(1.8.vmin))
            BasicText(it, Modifier.padding(horizontal = 2.4.vmin), style = type(2.7.vminText, Glass.ink, 480, 100f, Cut.LABEL, line = 1.4))
        }
        Spacer(Modifier.height(2.vmin))
        PaneButtons(Modifier.padding(horizontal = 2.4.vmin)) {
            PaneButton(button, primary = true, onClick = done)
            extra?.let { (words, act) -> PaneButton(words, primary = false, onClick = act) }
        }
    }
    LaunchedEffect(Unit) { field.requestFocus() }
}

/** A long text, which the arrows of the remote move by most of a page. */
@Composable
internal fun ReadingPage(title: String, text: String) = with(LocalMeasures.current) {
    val lines = remember(text) { text.lines().chunked(40).map { it.joinToString("\n") } }
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    Column(
        Modifier.fillMaxSize().padding(start = 3.vmin, end = 3.vmin, top = 5.vmin)
            .onPreviewKeyEvent {
                val way = when (it.key) {
                    Key.DirectionDown -> 1
                    Key.DirectionUp -> -1
                    else -> return@onPreviewKeyEvent false
                }
                if (it.type == KeyEventType.KeyDown) scope.launch { state.animateScrollBy(way * state.layoutInfo.viewportSize.height * .8f) }
                true
            }
            .focusRequester(focus).focusable(),
    ) {
        Head(title, null)
        Spacer(Modifier.height(2.6.vmin))
        val more = { there: Boolean -> if (there) Int.MAX_VALUE else 0 }
        LazyColumn(Modifier.fading({ more(state.canScrollBackward) }, { more(state.canScrollForward) }).padding(horizontal = 2.4.vmin), state, PaddingValues(bottom = 5.vmin)) {
            items(lines) { BasicText(it, style = type(1.9.vminText, Glass.soft, 430, 100f, Cut.LABEL, line = 1.45)) }
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
}
