package sh.contrail.shared.display

import android.os.SystemClock
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import kotlinx.coroutines.delay
import sh.contrail.engine.View
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.design.Measures
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.type

/** A pane of smoked glass. Light falls on it from the upper left, and the edge that faces up catches it. */
@Composable
fun Measures.Pane(round: Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(round)
    Box(
        modifier
            .dropShadow(shape, Shadow(5.vmin, Color(2, 6, 12).copy(alpha = .42f), offset = DpOffset(0.vmin, 1.6.vmin)))
            .clip(shape)
            .background(Glass.tint)
            .background(Brush.linearGradient(0f to Color.White.copy(alpha = .1f), .26f to Color.White.copy(alpha = .025f), .52f to Color.Transparent))
            .border(.12.vmin, Brush.verticalGradient(0f to Color.White.copy(alpha = .22f), .3f to Color.White.copy(alpha = .09f), 1f to Color.White.copy(alpha = .07f)), shape),
    ) { content() }
}

/** A small line in capitals over a title. */
@Composable
fun Measures.Kicker(text: String, modifier: Modifier = Modifier) = BasicText(
    text.uppercase(), modifier, style = type(2.3.vminText, Glass.soft, 640, 112f, Cut.LABEL, spacing = .1, line = 1.2),
)

/** The room that a button has around it for its ring. */
private const val RING = 1.05f

/** Buttons side by side, the first of which stands in line with the words above it. */
@Composable
fun Measures.PaneButtons(modifier: Modifier = Modifier, content: @Composable () -> Unit) =
    Row(modifier.offset(x = -RING.vmin), horizontalArrangement = Arrangement.spacedBy(0.vmin)) { content() }

/** A round button for a remote: what has the focus has a light ring, and nothing else moves. */
@Composable
fun Measures.PaneButton(text: String, primary: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    val ground = when {
        primary -> Tokens.Colour.signal
        focused -> Color.White.copy(alpha = .2f)
        else -> Color.White.copy(alpha = .1f)
    }
    Box(
        modifier
            // The ring stands a little off the button, so that it can be seen on the bright one too.
            .border(.5.vmin, if (focused) Glass.ink else Color.Transparent, CircleShape)
            .padding(RING.vmin)
            .clip(CircleShape)
            .background(ground)
            .then(if (primary) Modifier else Modifier.border(.14.vmin, Color.White.copy(alpha = .14f), CircleShape))
            .clickable(touch, indication = null, role = Role.Button, onClick = onClick)
            // Three of them have to stand side by side on the short side of a tablet too.
            .padding(horizontal = (if (upright) 2.6 else 3.8).vmin, vertical = 1.5.vmin),
    ) {
        BasicText(text, style = type((if (upright) 3.6 else 4).vminText, if (primary) Tokens.Colour.textOnSignal else Glass.ink, 560, 104f, Cut.TEXT, line = 1.2), maxLines = 1)
    }
}

/** How much is left of something, as a trail that gets shorter, with the dot at its head. */
@Composable
fun Measures.TrailBar(share: Float, modifier: Modifier = Modifier) = Canvas(modifier.fillMaxWidth().height(1.3.vmin)) {
    val middle = size.height / 2
    val dot = size.height
    drawLine(Glass.hair, Offset(0f, middle), Offset(size.width, middle), .2.vminPx, StrokeCap.Round)
    val head = dot / 2 + (size.width - dot) * share.coerceIn(0f, 1f)
    if (head > dot) drawLine(Brush.horizontalGradient(0f to Glass.ink.copy(alpha = 0f), 1f to Glass.ink.copy(alpha = .78f), endX = head), Offset(0f, middle), Offset(head, middle), .36.vminPx, StrokeCap.Round)
    drawCircle(Tokens.Colour.signal, dot / 2, Offset(head, middle))
}

/** Milliseconds. A key that was on its way to something else must not let anyone in. */
private const val TOO_SOON = 700L

/** Someone new wants to cast. */
@Composable
fun Prompt(approval: View.Approval, onAnswer: (allow: Boolean, remember: Boolean) -> Unit, modifier: Modifier = Modifier) {
    val up = remember { Animatable(0f) }
    LaunchedEffect(Unit) { up.animateTo(1f, tween(Tokens.Motion.base, easing = Tokens.Motion.easeOut)) }
    val since = remember(approval.id) { SystemClock.elapsedRealtime() }
    var left by remember(approval.id) { mutableFloatStateOf(1f) }
    LaunchedEffect(approval.id, approval.expiresAt) {
        val whole = (approval.expiresAt - since).coerceAtLeast(1)
        while (true) {
            // Once a second and without a glide: a bar that glides is an animation that never stops.
            left = (approval.expiresAt - SystemClock.elapsedRealtime()) / whole.toFloat()
            delay(1_000)
        }
    }
    val answer = { allow: Boolean, remember: Boolean ->
        if (SystemClock.elapsedRealtime() - since > TOO_SOON) onAnswer(allow, remember)
    }
    with(LocalMeasures.current) {
        Box(
            modifier.fillMaxSize().drawBehind {
                drawRect(Brush.verticalGradient(0f to Color.Black.copy(alpha = .34f), 1f to Color.Black.copy(alpha = .74f)), alpha = up.value.coerceIn(0f, 1f))
            }.padding(6.vmin),
            Alignment.BottomCenter,
        ) {
            Pane(4.4.vmin, Modifier.widthIn(104.vmin, 128.vmin).width(IntrinsicSize.Max).graphicsLayer { alpha = up.value; translationY = (1 - up.value) * size.height * .4f }) {
                Column(Modifier.padding(start = 5.6.vmin, end = 5.6.vmin, top = 4.4.vmin, bottom = 3.2.vmin)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f, fill = false)) {
                            Kicker(if (approval.waiting > 0) "Someone new, and ${approval.waiting} more waiting" else "Someone new")
                            Spacer(Modifier.height(1.2.vmin))
                            BasicText(
                                approval.name, style = type(6.8.vminText, Glass.ink, 640, 112f, Cut.DISPLAY, line = 1.06),
                                maxLines = 2, overflow = TextOverflow.Ellipsis,
                            )
                            BasicText("wants to share here", style = type(4.6.vminText, Glass.ink.copy(alpha = .88f), 440, 104f, Cut.TEXT, line = 1.15))
                            if (approval.number != null) {
                                Spacer(Modifier.height(2.2.vmin))
                                BasicText("Type this number on ${approval.name} to let it in.", style = type(3.6.vminText, Glass.soft, 430, 100f, Cut.TEXT, line = 1.25))
                            }
                        }
                        approval.number?.let {
                            Spacer(Modifier.width(6.vmin))
                            BasicText(it, style = type(22.vminText, Glass.ink, 640, 112f, Cut.LARGEST, spacing = .03, line = .9), maxLines = 1)
                        }
                    }
                    if (approval.number == null) {
                        val first = remember { FocusRequester() }
                        Spacer(Modifier.height(2.6.vmin))
                        PaneButtons {
                            PaneButton("Allow", primary = true, Modifier.focusRequester(first)) { answer(true, true) }
                            PaneButton("Just this once", primary = false) { answer(true, false) }
                            PaneButton("Don’t allow", primary = false) { answer(false, false) }
                        }
                        LaunchedEffect(approval.id) { first.requestFocus() }
                    }
                    Spacer(Modifier.height(3.vmin))
                    TrailBar(left)
                }
            }
        }
    }
}

/** A question with two answers, over a cast. The first answer has the focus. */
@Composable
fun Question(title: String, yes: String, no: String, onAnswer: (Boolean) -> Unit, modifier: Modifier = Modifier) = with(LocalMeasures.current) {
    val first = remember { FocusRequester() }
    Pane(4.4.vmin, modifier) {
        Column(Modifier.padding(start = 5.6.vmin, end = 5.6.vmin, top = 4.4.vmin, bottom = 3.8.vmin)) {
            BasicText(title, Modifier.widthIn(max = 100.vmin), style = type(4.6.vminText, Glass.ink, 600, 108f, Cut.TEXT, line = 1.2), maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(2.6.vmin))
            PaneButtons {
                PaneButton(yes, primary = true, Modifier.focusRequester(first)) { onAnswer(true) }
                PaneButton(no, primary = false) { onAnswer(false) }
            }
        }
    }
    LaunchedEffect(Unit) { first.requestFocus() }
}

/** The small code, which stands over a cast for a moment after a button was pressed. */
@Composable
fun Corner(pairing: View.Pairing, modifier: Modifier = Modifier) = with(LocalMeasures.current) {
    val qr = pairing.qr
    if (qr == null && pairing.code == null) return@with
    val em = 2f
    Pane((1.9f * em).vmin, modifier) {
        Row(Modifier.padding(start = (.8f * em).vmin, top = (.8f * em).vmin, bottom = (.8f * em).vmin, end = (1.7f * em).vmin), verticalAlignment = Alignment.CenterVertically) {
            if (qr != null) {
                // Whole pixels for every module: a code this small has none to lose. Two modules of plate around it are enough to be read.
                val module = maxOf(2, (9.5f * em / (qr.size + 4)).vminPx.toInt())
                Box(Modifier.clip(RoundedCornerShape((.7f * em).vmin)).background(Glass.plate).padding(pixels(module * 2))) {
                    QrTrails(qr, Ink.DARK, Modifier.size(pixels(module * qr.size)))
                }
                Spacer(Modifier.width((1.3f * em).vmin))
            }
            Column {
                BasicText("SHARE YOUR SCREEN", style = type((.98f * em).vminText, Glass.soft, 640, 112f, Cut.LABEL, spacing = .1, line = 1.2))
                pairing.code?.let {
                    Spacer(Modifier.height((1.1f * em).vmin))
                    Code(it, (2.4f * em).vmin, Glass.ink)
                    Spacer(Modifier.height((.9f * em).vmin))
                }
                pairing.site?.let { BasicText(it, style = type((1.6f * em).vminText, Glass.ink, 600, 112f, Cut.TEXT, line = 1.15), maxLines = 1) }
            }
        }
    }
}

/** What is wrong, and what to do next. */
fun words(notice: View.Notice): String = when (notice) {
    View.Notice.PROTECTED -> "This video is protected and can’t be cast."
    View.Notice.FORMAT -> "This display can’t play that format."
    View.Notice.LOST -> "The connection to the other device was lost."
    View.Notice.LOAD -> "This could not be loaded. Check the link and try again."
    View.Notice.COPY -> "Another display uses the keys of this one, and only one of them can work. Clear the data of this app to make it a display of its own."
    View.Notice.REFUSED -> "The server refused this display. Check its address in the settings."
}

@Composable
fun NoticePane(text: String, modifier: Modifier = Modifier) = with(LocalMeasures.current) {
    val size = if (text.length > 64) 3.5f else 4.2f
    Pane(3.6.vmin, modifier.widthIn(max = 150.vmin)) {
        Row(Modifier.padding(start = 2.4.vmin, end = 3.8.vmin, top = 1.9.vmin, bottom = 2.vmin), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size((size * 1.17f).vmin).clip(CircleShape).background(Color(0xFFFF7A5C)), Alignment.Center) {
                BasicText("!", style = type((size * .78f).vminText, Color(0xFF2B0A04), 800, 100f, Cut.TEXT))
            }
            Spacer(Modifier.width(1.8.vmin))
            BasicText(text, style = type(size.vminText, Glass.ink, 500, 104f, Cut.TEXT, line = 1.22))
        }
    }
}

/** Who is about to share, on the black before the picture comes, under the trail and the dot of the product. */
@Composable
fun CurtainLabel(text: String, modifier: Modifier = Modifier) {
    val shown = remember(text) { Animatable(0f) }
    LaunchedEffect(text) { shown.animateTo(1f, tween(Tokens.Motion.base, 350, Tokens.Motion.easeOut)) }
    with(LocalMeasures.current) {
        Column(modifier.graphicsLayer { alpha = shown.value }.widthIn(max = 146.vmin), horizontalAlignment = Alignment.CenterHorizontally) {
            Canvas(Modifier.size(9.7.vmin, 1.3.vmin)) {
                val dot = size.height
                trail(Offset(0f, dot / 2), Offset(size.width - dot / 2, dot / 2), .6.vminPx, dot, Glass.soft)
            }
            Spacer(Modifier.height(3.4.vmin))
            BasicText(text, style = type(6.vminText, Glass.ink, 600, 112f, Cut.DISPLAY, line = 1.16).copy(textAlign = TextAlign.Center), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** What is playing and how far it is, for a moment after someone pressed a button. */
@Composable
fun Controls(cast: View.Cast, modifier: Modifier = Modifier) = with(LocalMeasures.current) {
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(cast.paused) {
        while (true) {
            now = SystemClock.elapsedRealtime()
            delay(500)
        }
    }
    val duration = cast.duration
    val position = (cast.position + if (cast.paused || cast.busy) 0 else now - cast.at).coerceIn(0, duration ?: Long.MAX_VALUE)
    Pane(3.6.vmin, modifier) {
        Column(Modifier.width(110.vmin).padding(horizontal = 4.vmin, vertical = 3.2.vmin)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    BasicText(cast.title ?: cast.by, style = type(3.8.vminText, Glass.ink, 600, 108f, Cut.TEXT, line = 1.2), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(.4.vmin))
                    BasicText(if (cast.title != null) "From ${cast.by}" else "Playing here", style = type(2.6.vminText, Glass.soft, 460, 102f, Cut.LABEL, line = 1.25), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Spacer(Modifier.width(3.vmin))
                PlayMark(cast.paused, Modifier.size(4.2.vmin))
            }
            if (duration != null && duration > 0) {
                Spacer(Modifier.height(2.6.vmin))
                TrailBar(position / duration.toFloat())
                Spacer(Modifier.height(1.2.vmin))
                Row {
                    val small = type(2.4.vminText, Glass.soft, 480, 102f, Cut.LABEL, line = 1.2)
                    BasicText(length(position), style = small)
                    Spacer(Modifier.weight(1f))
                    BasicText(length(duration), style = small)
                }
            }
        }
    }
}

@Composable
private fun PlayMark(paused: Boolean, modifier: Modifier) = Canvas(modifier.semantics { contentDescription = if (paused) "Paused" else "Playing" }) {
    val w = size.width
    if (paused) {
        val wide = w * .2f
        for (x in listOf(.28f, .72f)) drawLine(Glass.ink, Offset(w * x, w * .22f), Offset(w * x, w * .78f), wide, StrokeCap.Round)
    } else {
        val path = Path().apply {
            moveTo(w * .3f, w * .2f)
            lineTo(w * .8f, w * .5f)
            lineTo(w * .3f, w * .8f)
            close()
        }
        drawPath(path, Glass.ink, style = Stroke(w * .12f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        drawPath(path, Glass.ink)
    }
}

private fun length(milliseconds: Long): String {
    val seconds = milliseconds / 1000
    val (h, m, s) = Triple(seconds / 3600, seconds / 60 % 60, seconds % 60)
    fun two(n: Long) = n.toString().padStart(2, '0')
    return if (h > 0) "$h:${two(m)}:${two(s)}" else "$m:${two(s)}"
}
