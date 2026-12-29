package sh.contrail.shared.display

import android.text.format.DateFormat
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import sh.contrail.engine.CardShape
import sh.contrail.engine.ClockStyle
import sh.contrail.engine.Settings
import sh.contrail.engine.View
import sh.contrail.engine.Weather
import sh.contrail.engine.WeatherDetail
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.design.Measures
import sh.contrail.shared.design.Mona
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.capitals
import sh.contrail.shared.design.type
import sh.contrail.shared.sky.SkyPane
import sh.contrail.sky.Look

/** How far everything stands from the edges of the display, and the size of small type. */
private const val EDGE = 7f
private const val SMALL = 2.4f

/** How the face comes in and goes out: it follows the black, and the ink follows the sky. */
class FaceMotion {
    internal val name = Part(-1f)
    internal val now = Part(1.2f)
    internal val card = Part(1.8f)

    /** One of the three things on the picture. [by] is how far it moves as it comes, in hundredths of the display. */
    internal class Part(val by: Float) {
        val there = Animatable(0f)
    }

    /** On its way out. Then nothing waits behind it that would be left without it. */
    var leaving by mutableStateOf(false)
        private set

    suspend fun enter() = coroutineScope {
        leaving = false
        listOf(name, now, card).mapIndexed { i, part ->
            async { part.there.animateTo(1f, tween(520, 40 * i, Tokens.Motion.easeOut)) }
        }.awaitAll()
    }

    /** Everything in its place at once, for a picture. */
    suspend fun show() = listOf(name, now, card).forEach { it.there.snapTo(1f) }

    suspend fun leave() = coroutineScope {
        leaving = true
        listOf(name, now, card).map { part -> async { part.there.animateTo(0f, tween(400, easing = Tokens.Motion.easeIn)) } }.awaitAll()
    }
}

/**
 * What stands in front of the sky: the display's name at the top left, the time and the weather low on the left, and the
 * way in on a small card low on the right. Nothing else.
 *
 * Where the sky is a finished picture, [frost] is a blurred copy of it for the smoked glass of the card, and [cover] says
 * how much of that picture is there. The living sky ([moves]) frosts itself: [onPanes] hears what stands in front of it,
 * moved by the [drift] of everything that stands still.
 */
@Composable
fun Face(
    view: View, settings: Settings, look: Look, motion: FaceMotion, modifier: Modifier = Modifier, now: Long? = null,
    moves: Boolean = false, frost: ImageBitmap? = null, cover: () -> Float = { 1f }, drift: () -> Offset = { Offset.Zero }, onPanes: (List<SkyPane>) -> Unit = {},
) {
    val measures = LocalMeasures.current
    // The words change ink twice a day. They go out and come back, so that nobody sees them flip.
    val inks = remember { Inks() }
    var ink by remember { mutableStateOf(inks.on(look, moves)) }
    val turning = remember { Animatable(1f) }
    LaunchedEffect(look, moves) {
        while (true) {
            val next = inks.on(look, moves)
            if (next.dark != ink.dark) {
                turning.animateTo(0f, tween(420, easing = FastOutLinearInEasing))
                ink = next
                turning.animateTo(1f, tween(700, easing = LinearOutSlowInEasing))
            } else {
                turning.snapTo(1f)
                ink = next
            }
            // A sky that has asked for another ink for long enough gets it, also when it says nothing new.
            delay(20_000)
        }
    }

    var whole by remember { mutableStateOf(IntSize.Zero) }
    var card by remember { mutableStateOf(IntSize.Zero) }
    var left by remember { mutableStateOf(IntSize.Zero) }
    val edge = with(measures) { EDGE.vminPx }
    val radius = with(measures) { 2.8.vminPx }
    val glass = ink.dark && !motion.leaving
    LaunchedEffect(whole, card, left, glass) {
        if (whole == IntSize.Zero) return@LaunchedEffect
        // In large steps: a digit that is a little wider than the last is no reason to move the sun.
        val grid = min(whole.width, whole.height) / 12f
        snapshotFlow { drift().let { IntOffset(it.x.roundToInt(), it.y.roundToInt()) } }.collect { by ->
            onPanes(
                listOf(
                    SkyPane(whole.width - edge - card.width + by.x, whole.height - edge - card.height + by.y, card.width.toFloat(), card.height.toFloat(), radius, glass),
                    SkyPane(0f, whole.height - 2 * grid, if (left.width == 0) 0f else ceil((edge + left.width) / grid) * grid, 2 * grid, 0f, false),
                ),
            )
        }
    }

    // A picture that changes thirty times a second under these words is no reason to draw them again.
    val kept = if (moves) Modifier.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen } else Modifier
    Box(modifier.fillMaxSize().then(kept).onSizeChanged { whole = it }) {
        with(measures) {
            if (settings.showName && view.name.isNotBlank()) {
                Name(view.name, ink, Modifier.align(Alignment.TopStart).padding(EDGE.vmin).coming(motion.name, this))
            }
            Now(
                view.weather, settings, ink, now,
                Modifier.align(Alignment.BottomStart).padding(EDGE.vmin)
                    .onSizeChanged { left = it }
                    .coming(motion.now, this).graphicsLayer { alpha = turning.value },
            )
            val behind: DrawScope.() -> Unit = draw@{
                if (frost == null || !ink.dark || cover() == 0f) return@draw
                translate(edge + size.width - whole.width, edge + size.height - whole.height) { drawImage(frost, dstSize = whole, alpha = cover(), filterQuality = FilterQuality.Medium) }
            }
            Card(
                view.pairing, settings.card, ink, frosted = moves || frost != null, behind,
                Modifier.align(Alignment.BottomEnd).padding(EDGE.vmin)
                    .onSizeChanged { card = it }
                    .coming(motion.card, this).graphicsLayer { alpha = turning.value },
            )
        }
    }
}

private fun Modifier.coming(part: FaceMotion.Part, measures: Measures) = graphicsLayer {
    alpha = part.there.value
    translationY = with(measures) { part.by.vminPx } * (1 - part.there.value)
}

/** How far a shadow goes around type of [size], as a share of it that a style sheet would call its blur. Android blurs a little further for the same number. */
private fun Measures.around(size: Float, share: Float) = size.vminPx * share * .866f

/** A soft shade of the sky's own making behind words that stand straight on it. Most skies ask for none. */
private fun Modifier.shaded(shade: Color, wide: Dp, high: Dp) = drawBehind {
    if (shade.alpha == 0f) return@drawBehind
    val rx = size.width / 2 + wide.toPx()
    val ry = size.height / 2 + high.toPx()
    fun part(of: Float) = shade.copy(alpha = shade.alpha * of)
    val brush = Brush.radialGradient(.38f to shade, .54f to part(.84f), .7f to part(.5f), .86f to part(.18f), 1f to part(0f), center = Offset.Zero, radius = 1f)
    drawContext.canvas.save()
    drawContext.transform.translate(size.width / 2, size.height / 2)
    drawContext.transform.scale(rx, ry, Offset.Zero)
    drawRect(brush, Offset(-1f, -1f), Size(2f, 2f))
    drawContext.canvas.restore()
}

@Composable
private fun Measures.Name(name: String, ink: Ink, modifier: Modifier) {
    val size = SMALL.vmin
    Box(modifier.widthIn(max = 96.vmin).shaded(ink.nameShade, 8.vmin, 3.5.vmin)) {
        @Composable
        fun words(halo: Color, wide: Float, modifier: Modifier = Modifier) = BasicText(
            name,
            modifier.capitals(size).offset(x = -size * .065f),
            style = type(SMALL.vminText, ink.name, 560, 106f, Cut.LABEL, spacing = .012, halo = halo to around(SMALL, wide)),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        words(ink.nameHalo, .5f)
        // A cloud's edge can run right through these small letters, half on white and half on blue: a second shade, close in.
        if (ink.deep) words(ink.nameHalo.copy(alpha = ink.nameHalo.alpha / 2), .16f, Modifier.clearAndSetSemantics {})
    }
}

// ------------------------------------------------------------------ the time and the weather

/** The time of the display's own clock, looked at again on every minute and every ten seconds between: a display that gets its time from the network after it starts jumps by hours. */
@Composable
private fun rememberMinute(fixed: Long?): ZonedDateTime {
    var at by remember { mutableLongStateOf(fixed ?: System.currentTimeMillis()) }
    LaunchedEffect(fixed) {
        while (fixed == null) {
            at = System.currentTimeMillis()
            delay(min(10_000L, 60_000 - at % 60_000 + 30))
        }
    }
    // Compared by the minute, so that nothing is drawn between two of them.
    val minute = (fixed ?: at) / 60_000
    return remember(minute) { ZonedDateTime.ofInstant(Instant.ofEpochMilli(minute * 60_000), ZoneId.systemDefault()) }
}

@Composable
private fun Measures.Now(weather: Weather?, settings: Settings, ink: Ink, fixed: Long?, modifier: Modifier) {
    val time = rememberMinute(fixed)
    val kind = weather?.takeIf { settings.weather != WeatherDetail.OFF }?.let { WeatherKind.of(it.code) }
    val shown = weather?.takeIf { settings.weather != WeatherDetail.OFF }
    val size = SMALL.vmin
    @Composable
    fun small(alpha: Float = 1f) = type(SMALL.vminText, ink.time.copy(alpha = alpha), 500, 104f, Cut.LABEL, spacing = .012, halo = ink.halo to around(SMALL, .5f))

    Column(modifier.shaded(ink.shade, 16.vmin, 11.vmin)) {
        if (settings.showDate) {
            BasicText(date(time), Modifier.capitals(size), style = small(), maxLines = 1)
            Spacer(Modifier.height(3.3.vmin))
        }
        Row(verticalAlignment = Alignment.Bottom) {
            if (settings.showClock) {
                Clock(time, settings.clock, ink)
                Spacer(Modifier.width(2.9.vmin))
            }
            if (shown != null) Outside(shown, kind, ink)
        }
        if (shown != null && settings.weather == WeatherDetail.DETAILED) {
            Spacer(Modifier.height(3.2.vmin))
            Row {
                val range = listOfNotNull(shown.high?.let { "\u2191${degrees(it)}" }, shown.low?.let { "\u2193${degrees(it)}" }).joinToString("  ")
                val parts = listOfNotNull(kind?.words(shown.isDay), range, settings.place?.name).filter { it.isNotBlank() }
                parts.forEachIndexed { i, words ->
                    if (i > 0) Spacer(Modifier.width(1.5.vmin))
                    BasicText(words, Modifier.capitals(size), style = small(if (i > 0) .82f else 1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

private fun degrees(value: Double) = "${value.roundToInt()}°".replace('-', '\u2212')

/** The words on the display are English. A display that is not set to a kind of English gets the day before the month, as most of the world has it. */
@Composable
private fun date(time: ZonedDateTime): String {
    val locale = LocalConfiguration.current.locales[0].takeIf { it.language == "en" } ?: Locale.UK
    val pattern = DateFormat.getBestDateTimePattern(locale, "EEEEdMMMM")
    return DateTimeFormatter.ofPattern(pattern, locale).format(time)
}

/**
 * The family's own figures, each in the room of a nought and a one in its own: 11:11 is set, not spaced out. Its figures
 * of equal width are another drawing, with a slashed nought, which is not this clock.
 */
@Composable
private fun Measures.Clock(time: ZonedDateTime, style: ClockStyle, ink: Ink) {
    val context = LocalContext.current
    val twelve = when (style) {
        ClockStyle.AUTO -> !DateFormat.is24HourFormat(context)
        ClockStyle.TWELVE -> true
        ClockStyle.TWENTY_FOUR -> false
    }
    val hours = if (twelve) "${(time.hour + 11) % 12 + 1}" else "%02d".format(Locale.ROOT, time.hour)
    val minutes = "%02d".format(Locale.ROOT, time.minute)
    val size = 7.vmin
    // Light type on a dark ground looks heavier than it is.
    val text = type(7.vminText, ink.time, if (ink.dark) 300 else 320, 100f, Cut.LARGEST, halo = ink.halo to around(7f, .23f))

    @Composable
    fun figure(digit: Char, first: Boolean = false) {
        val one = digit == '1'
        val edge = if (!first) 0f else if (one) -.045f else -.035f
        Box(Modifier.width(size * ((if (one) .37f else .58f) + edge)), Alignment.BottomCenter) {
            BasicText(digit.toString(), Modifier.offset(x = size * edge / 2).capitals(size), style = text, softWrap = false, overflow = TextOverflow.Visible)
        }
    }
    val spoken = "$hours:$minutes" + if (twelve) (if (time.hour < 12) " am" else " pm") else ""
    // What stands after the time must not hop when a minute ends in a one.
    val room = size * (hours.sumOf { if (it == '1') .37 else .58 } + .22 + 2 * .58 + if (twelve) .62 else .0).toFloat()
    Row(Modifier.widthIn(min = room).semantics(mergeDescendants = true) { contentDescription = spoken }, verticalAlignment = Alignment.Bottom) {
        hours.forEachIndexed { i, digit -> figure(digit, first = i == 0) }
        Box(Modifier.width(size * .22f), Alignment.BottomCenter) { BasicText(":", Modifier.offset(y = -size * .09f).capitals(size), style = text) }
        minutes.forEach { figure(it) }
        if (twelve) {
            Spacer(Modifier.width(1.vmin))
            BasicText(if (time.hour < 12) "am" else "pm", Modifier.capitals(SMALL.vmin), style = type(SMALL.vminText, ink.time, 560, 106f, Cut.LABEL, spacing = .03, halo = ink.halo to around(SMALL, .5f)))
        }
    }
}

@Composable
private fun Measures.Outside(weather: Weather, kind: WeatherKind?, ink: Ink) {
    val size = 3.8.vmin
    Row(verticalAlignment = Alignment.Bottom) {
        // The drawing stands around the middle of the figures, as tall again as they are.
        if (kind != null) {
            kind.Drawing(weather.isDay, ink.time, Modifier.offset(x = -.5.vmin, y = 1.vmin).size(4.8.vmin))
            Spacer(Modifier.width(.3.vmin))
        }
        BasicText(
            degrees(weather.temp), Modifier.capitals(size),
            style = type(3.8.vminText, ink.time, 430, 100f, Cut.TEXT, spacing = -.005, halo = ink.halo to around(3.8f, .5f)), maxLines = 1,
        )
    }
}

// ------------------------------------------------------------------ the way in

/** What the card says. */
private class Reading(val pairing: View.Pairing, val sign: Boolean = false, val title: String? = null, val words: List<AnnotatedString>)

private fun read(pairing: View.Pairing, strong: SpanStyle, address: SpanStyle): Reading {
    val site = pairing.site
    fun plain(vararg lines: String) = lines.map(::AnnotatedString)
    fun app(before: String) = buildAnnotatedString {
        append(before)
        withStyle(strong) { append("Contrail app") }
    }
    return when (pairing.problem) {
        View.Problem.OFFLINE -> Reading(pairing, sign = true, title = "No connection", words = plain(if (site == null || isAddress(site)) "Your server can’t" else "$site can’t", "be reached."))
        View.Problem.CONNECTING -> Reading(pairing, sign = true, title = "Connecting", words = plain("The code will be", "here in a moment."))
        View.Problem.LOCKED -> Reading(pairing, title = "Too many tries", words = plain(if (pairing.qr != null) "Scan instead, or type again later." else "Type again later."))
        null -> when {
            pairing.code != null && site != null -> Reading(
                pairing,
                words = if (isAddress(site)) {
                    // An address breaks after its scheme and nowhere else, and the scheme stands beside the words, so that the card is no taller than it has to be.
                    val pieces = site.split(Regex("(?<=://)"))
                    val go = buildAnnotatedString { append("Go to"); if (pieces.size > 1) { append(" "); withStyle(address) { append(pieces.first()) } } }
                    listOf(go) + pieces.drop(if (pieces.size > 1) 1 else 0).map { AnnotatedString(it, address) } + AnnotatedString("and enter")
                } else {
                    listOf(buildAnnotatedString { append("Go to "); withStyle(strong) { append(site) } }, AnnotatedString("and enter"))
                },
            )
            // Without the internet there is nowhere to type a code but in the app, which would rather scan.
            pairing.qr != null && site == null -> Reading(pairing, words = listOf(app("Scan with the "), AnnotatedString("on this network")))
            pairing.code != null -> Reading(pairing, words = listOf(app("Open the "), AnnotatedString("on this network"), AnnotatedString("and enter")))
            pairing.qr != null -> Reading(pairing, words = plain("Scan to share", "your screen here"))
            else -> Reading(pairing, sign = true, title = "Getting ready", words = plain("The code will be", "here in a moment."))
        }
    }
}

/** With a scheme, a port or numbers it is an address to copy letter by letter, without them it is a name. */
private fun isAddress(site: String) = Regex("""[:/]|\d\.\d""").containsMatchIn(site)

/**
 * The card. A QR code needs light around it, so it stands on paper, and its four modules of quiet are the card's own
 * margin. Beside or under it the card is the same paper while the sun is up, and smoked glass from dusk on, so that in
 * a dark room only the QR code itself is light.
 */
@Composable
private fun Measures.Card(pairing: View.Pairing, shape: CardShape, ink: Ink, frosted: Boolean, behind: DrawScope.() -> Unit, modifier: Modifier) {
    val soft = ink.time.copy(alpha = .76f)
    val reading = remember(pairing, ink.dark) {
        read(
            pairing,
            SpanStyle(color = ink.time, fontWeight = FontWeight(640), fontFamily = Mona.sans(640, 106f, Cut.LABEL)),
            SpanStyle(color = ink.time, fontWeight = FontWeight(560), fontFamily = Mona.mono(560)),
        )
    }
    val qr = pairing.qr
    // A module is 1/180 of the display's shorter side, in whole pixels: a camera reads edges, and an edge between two
    // pixels is a grey one. A longer link has more modules, and they get smaller before the card takes over the corner.
    val modules = (qr?.size ?: 37) + 8
    val module = max(2, min((1f.vminPx / 1.8f).roundToInt(), (32.vminPx / modules).toInt()))
    val pad = pixels(module * 4)
    val plate = pixels(module * modules)
    val room = plate - pad * 2
    val corner: Shape = RoundedCornerShape(2.8.vmin)
    val sheet = if (ink.dark) Color(18, 27, 45).copy(alpha = if (frosted) .78f else .9f) else ink.paper

    @Composable
    fun Words(room: Dp, modifier: Modifier) = Column(modifier) {
        val line = type(SMALL.vminText, soft, 460, 102f, Cut.LABEL, spacing = .008, line = 1.32)
        if (reading.sign) {
            Mark(ink.time, Modifier.size(3.6.vmin).graphicsLayer { alpha = if (pairing.problem == View.Problem.OFFLINE) .38f else 1f })
            Spacer(Modifier.height(1.7.vmin))
        }
        reading.title?.let {
            BasicText(it, style = type(SMALL.vminText, ink.time, 640, 106f, Cut.LABEL, spacing = .004, line = 1.32))
            Spacer(Modifier.height(.7.vmin))
        }
        for (words in reading.words) Fitted(words, line, room)
        pairing.code?.let {
            Spacer(Modifier.height(1.5.vmin))
            Code(it, 4.67.vmin, ink.time, room = room)
        }
    }

    val shadow = if (ink.dark) Shadow(3.6.vmin, Color(2, 6, 12).copy(alpha = .3f), offset = DpOffset(0.vmin, 1.2.vmin))
    else Shadow(3.6.vmin, Color(8, 18, 34).copy(alpha = .16f), offset = DpOffset(0.vmin, 1.2.vmin))
    val framed = modifier.then(if (ink.dark) Modifier else Modifier.dropShadow(corner, shadow)).clip(corner).drawBehind(behind)
    if (qr == null) {
        Box(framed.background(sheet).width(plate).padding(pad)) { Words(room, Modifier) }
        return
    }
    val hair = max(1f, .1f.vminPx)
    if (shape == CardShape.WIDE) {
        Row(framed.height(IntrinsicSize.Min)) {
            Box(Modifier.background(ink.paper).padding(pad)) { QrTrails(qr, Ink.DARK, Modifier.size(room)) }
            val beside = pixels(module * 53)
            Box(
                Modifier.fillMaxHeight().width(beside).background(sheet).drawBehind {
                    if (!ink.dark) drawRect(Ink.DARK.copy(alpha = .17f), Offset(0f, pad.toPx()), Size(hair, size.height - 2 * pad.toPx()))
                }.padding(horizontal = pad),
                Alignment.CenterStart,
            ) { Words(beside - pad * 2, Modifier) }
        }
    } else {
        Column(framed.width(plate)) {
            Box(Modifier.background(ink.paper).padding(pad)) { QrTrails(qr, Ink.DARK, Modifier.size(room)) }
            Box(
                Modifier.background(sheet).drawBehind {
                    if (!ink.dark) drawRect(Ink.DARK.copy(alpha = .17f), Offset(pad.toPx(), 0f), Size(size.width - 2 * pad.toPx(), hair))
                }.padding(start = pad, end = pad, top = pad * .8f, bottom = pad),
            ) { Words(room, Modifier.width(room)) }
        }
    }
}

/** One line of words, set a little smaller when it is too long for its room, and in two only when it has to be. */
@Composable
private fun Fitted(words: AnnotatedString, style: TextStyle, room: Dp) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val fitted = remember(words, style, room) {
        val wide = with(density) { room.roundToPx() }
        floatArrayOf(1f, .96f, .92f, .88f, .84f, .8f, .76f).map { style.copy(fontSize = style.fontSize * it) }
            .firstOrNull { measurer.measure(words, it, softWrap = false, maxLines = 1).size.width <= wide } ?: style.copy(fontSize = style.fontSize * .84f)
    }
    BasicText(words, style = fitted)
}
