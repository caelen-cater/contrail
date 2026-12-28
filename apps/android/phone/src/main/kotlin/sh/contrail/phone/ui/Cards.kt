package sh.contrail.phone.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import sh.contrail.core.CastMode
import sh.contrail.core.PlaybackState
import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.Display
import sh.contrail.engine.sending.Links
import sh.contrail.engine.sending.SendView
import sh.contrail.engine.sending.Source
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.display.Mark

/** What every card begins with. */
@Composable
private fun Head(title: String, body: String, line: String? = null, below: Boolean = true) = Column(Modifier.padding(start = MARGIN, end = MARGIN, top = if (LocalLow.current) 16.dp else 24.dp, bottom = if (LocalLow.current) 12.dp else if (below) 20.dp else 24.dp)) {
    if (title.isNotEmpty()) Title(title)
    if (body.isNotEmpty()) {
        Spacer(Modifier.height(8.dp))
        Body(body)
    }
    if (line != null) {
        Spacer(Modifier.height(10.dp))
        Body(line, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, Kinds.body(LocalPaper.current.text))
    }
}

@Composable
private fun Head(view: SendView, around: Around, below: Boolean = true) = heading(view, around).let { (title, body) -> Head(title, body, line(view, around), below) }

/** Buttons under each other, with the card's own margin around them. */
@Composable
private fun Buttons(top: Boolean = false, content: @Composable () -> Unit) =
    Column(Modifier.padding(start = MARGIN, end = MARGIN, top = if (top) 18.dp else 0.dp, bottom = MARGIN), Arrangement.spacedBy(10.dp)) { content() }

// ------------------------------------------------------------------ getting to a display

@Composable
internal fun HomeCard(view: SendView, around: Around, hands: Hands, onPage: (Page) -> Unit, onOnly: (String?) -> Unit) {
    // Something that was shared from another app waits here for a display, and this device cannot be that.
    val waiting = view.wish != null
    val typing = { display: Display? ->
        onOnly(display?.id)
        onPage(Page.CODE)
    }
    Head(view, around, below = view.displays.isEmpty())
    if (view.displays.isEmpty()) {
        Buttons { BigButton("Scan the code", icon = Icon.SCAN) { onPage(Page.SCAN) } }
    } else {
        for (display in view.displays) {
            Hair()
            Line(display.name ?: "A display without a name", value = "New".takeIf { !display.known }) {
                if (display.known) hands.display(display.id) else typing(display)
            }
        }
    }
    Cells {
        if (view.displays.isNotEmpty()) add(Cell(Icon.SCAN, "Scan", "Scan the code on a display") { onPage(Page.SCAN) })
        add(Cell(Icon.KEYS, "Type a code") { typing(null) })
        if (waiting) add(Cell(Icon.CLOSE, "Cancel") { hands.home() })
        else add(Cell(Icon.DISPLAY, "Be a display", "Use this ${around.device} as a display") { hands.beDisplay() })
    }
}

@Composable
internal fun SeveralCard(view: SendView, around: Around, hands: Hands) {
    Head(view, around, below = false)
    for (display in view.several) {
        Hair()
        Line(display.name ?: "A display without a name") { hands.display(display.id) }
    }
}

/** The code as the display writes it, large, with the light at the place where the next letter goes. */
@Composable
internal fun CodeCard(view: SendView, only: String?, around: Around, hands: Hands) {
    val display = view.displays.firstOrNull { it.id == only }
    val paper = LocalPaper.current
    val state = rememberTextFieldState(display?.half?.let { "$it " }.orEmpty())
    var code by remember { mutableStateOf(TypedCode.read(state.text.toString())) }
    var hint by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    fun send() {
        if (code.isPossible) hands.code(code.chars, only) else hint = if (code.chars.isEmpty()) "Type the code that the display shows." else "That is not the whole code yet. It has two groups, and four characters in the second."
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(view.codeLength) {
        snapshotFlow { state.text.toString() }.drop(1).collect { raw ->
            if (Links.find(raw) != null) return@collect hands.code(raw, null)
            val next = TypedCode.read(raw, code)
            if (next.chars != code.chars) hands.typing()
            code = next
            hint = next.rejected?.let(::words)
            if (next.isComplete(view.codeLength)) {
                // Long enough to see the last character arrive.
                delay(220)
                hands.code(next.chars, only)
            }
        }
    }
    val problem = hint ?: view.codeFailure?.let { codeProblem(it, view, around) }
    Head(if (display?.name != null) "Type the code on ${display.name}" else "Type the code", if (view.site.isEmpty()) "It is on the display, in two groups." else "It is on the display, next to ${view.site}.")
    CodeField(state, code, wrong = problem != null, busy = view.checkingCode, Modifier.padding(horizontal = MARGIN).focusRequester(focus), onDone = ::send)
    if (problem != null) Body(problem, Modifier.padding(start = MARGIN, end = MARGIN, top = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }, Kinds.body(paper.problem))
    Buttons(top = true) { BigButton(if (view.checkingCode) "Connecting" else "Connect", onClick = ::send) }
}

// ------------------------------------------------------------------ choosing what to show

/** Android has one permission for whatever records sound, and calls it by the name of the microphone. */
internal const val SOUND_BLOCKED = "Contrail may not listen to what you play here."
internal const val SOUND_UNBLOCK = "Allow it the microphone in the settings. It takes the sound from your apps, and the microphone stays off."

@Composable
private fun SoundBlocked(hands: Hands) {
    val here = remember { BringIntoViewRequester() }
    // The card may be longer than the screen, and this is at its end.
    LaunchedEffect(Unit) {
        withFrameNanos {}
        here.bringIntoView()
    }
    Column(Modifier.bringIntoViewRequester(here)) {
        Column(Modifier.padding(horizontal = MARGIN).semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(6.dp)) {
            Body(SOUND_BLOCKED, style = Kinds.body(LocalPaper.current.problem))
            Body(SOUND_UNBLOCK)
        }
        Buttons(top = true) { SecondButton("Open the settings", onClick = hands::systemSettings) }
    }
}

@Composable
internal fun ReadyCard(view: SendView, around: Around, hands: Hands, onPage: (Page) -> Unit, settings: PhoneSettings) {
    fun takes(mode: CastMode) = view.modes?.contains(mode) != false
    Head(view, around)
    if (takes(CastMode.Mirror)) Buttons { BigButton("Share this screen", icon = Icon.SEND) { hands.share(Source.SCREEN) } }
    Cells {
        if (takes(CastMode.File)) {
            add(Cell(Icon.PHOTO, "Photo", "Show a photo or a video") { hands.pickPhoto() })
            add(Cell(Icon.FILE, "File", "Play a file") { hands.share(Source.FILE) })
        }
        if (takes(CastMode.Mirror)) add(Cell(Icon.CAMERA, "Camera", "Show the camera") { hands.share(Source.CAMERA) })
        if (takes(CastMode.Url)) add(Cell(Icon.LINK, "Link", "Play a link") { onPage(Page.ADDRESS) })
    }
    if (takes(CastMode.Mirror)) {
        Hair()
        SwitchLine("Send the sound too", settings.sound, onChange = hands::sound)
        if (settings.soundBlocked) SoundBlocked(hands)
    }
}

@Composable
internal fun AddressCard(view: SendView, hands: Hands, onPage: (Page) -> Unit) {
    val state = rememberTextFieldState()
    var wrong by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun send() {
        val link = Content.link(state.text.toString())
        wrong = link == null
        if (link == null) return
        onPage(Page.MAIN)
        hands.play(link)
    }
    Head("Play a link", "One that leads straight to a video, a picture or music, such as an address ending in .mp4. Pages with a video in them do not work.")
    Column(Modifier.padding(horizontal = MARGIN)) {
        Field(
            state, "Address", Modifier.focusRequester(focus), "https://", Kinds.address(LocalPaper.current.text),
            KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Uri, ImeAction.Go), wrong, ::send,
        )
        if (wrong) Body("That is not a web address. It looks like https://example.org/film.mp4.", Modifier.padding(top = 12.dp), Kinds.body(LocalPaper.current.problem))
    }
    Buttons(top = true) { BigButton("Play it", icon = Icon.PLAY, onClick = ::send) }
}

// ------------------------------------------------------------------ on the way

/** The mark, coming and going while the display is on its way. */
@Composable
private fun Searching(modifier: Modifier = Modifier) {
    val beat = rememberInfiniteTransition(label = "searching")
    val paper = LocalPaper.current
    val alpha = if (LocalInspectionMode.current) remember { mutableFloatStateOf(.7f) } else beat.animateFloat(.2f, 1f, infiniteRepeatable(tween(900, easing = Tokens.Motion.easeBoth), RepeatMode.Reverse), label = "mark")
    Mark(paper.text, modifier.size(24.dp).graphicsLayer { this.alpha = alpha.value })
}

@Composable
internal fun WaitingCard(view: SendView, around: Around, hands: Hands) {
    Searching(Modifier.padding(start = MARGIN, top = 24.dp))
    Box(Modifier.offset(y = (-8).dp)) { Head(view, around, below = false) }
    Buttons { SecondButton("Cancel", onClick = hands::cancel) }
}

/** How long there is left to answer, as the display draws it. */
@Composable
private fun TimeLeft(until: Long?, now: () -> Long) {
    val whole = remember(until) { ((until ?: 0) - now()).coerceIn(1, 60_000) }
    var left by remember(until) { mutableFloatStateOf(1f) }
    val still = LocalInspectionMode.current
    LaunchedEffect(until) {
        while (until != null && !still) {
            left = ((until - now()) / whole.toFloat()).coerceIn(0f, 1f)
            delay(200)
        }
    }
    val paper = LocalPaper.current
    val share by animateFloatAsState(left, tween(220, easing = LinearEasing), label = "time left")
    Canvas(Modifier.fillMaxWidth().padding(horizontal = MARGIN).height(9.dp)) {
        val y = size.height / 2
        val head = size.height / 2 + (size.width - size.height) * share
        drawLine(paper.line, Offset(0f, y), Offset(size.width, y), 1.5.dp.toPx(), StrokeCap.Round)
        drawLine(Brush.horizontalGradient(0f to paper.text.copy(alpha = 0f), 1f to paper.text.copy(alpha = .8f), endX = head), Offset(0f, y), Offset(head, y), 2.5.dp.toPx(), StrokeCap.Round)
        drawCircle(Tokens.Colour.signal, y, Offset(head, y))
    }
}

@Composable
internal fun ApproveCard(view: SendView, around: Around, hands: Hands, now: () -> Long) {
    Head(view, around)
    TimeLeft(view.askedUntil, now)
    Buttons(top = true) { SecondButton("Cancel", onClick = hands::cancel) }
}

@Composable
internal fun NumberCard(view: SendView, around: Around, hands: Hands, now: () -> Long) {
    Head(view, around)
    NumberField(view.numberWrong, view.checkingNumber, Modifier.padding(horizontal = MARGIN), hands::number)
    if (view.numberWrong) Body("That is not the number. Look again.", Modifier.padding(start = MARGIN, end = MARGIN, top = 12.dp).semantics { liveRegion = LiveRegionMode.Assertive }, Kinds.body(LocalPaper.current.problem))
    Spacer(Modifier.height(20.dp))
    TimeLeft(view.askedUntil, now)
    Buttons(top = true) { SecondButton("Cancel", onClick = hands::cancel) }
}

@Composable
internal fun ReplaceCard(view: SendView, around: Around, hands: Hands) {
    Head(view, around)
    Buttons {
        BigButton("Replace it", icon = Icon.SEND, onClick = hands::replace)
        SecondButton("Leave it on", onClick = hands::cancel)
    }
}

@Composable
internal fun TroubleCard(view: SendView, around: Around, hands: Hands, onPage: (Page) -> Unit) {
    val message = explain(view.failure ?: return, view, around)
    Head(message.title, message.body)
    fun act(remedy: Remedy) = when (remedy) {
        Remedy.RETRY -> hands.retry()
        Remedy.AGAIN -> hands.again()
        Remedy.OTHER -> hands.other()
        Remedy.HOME -> hands.home()
        Remedy.SCAN -> {
            hands.home()
            onPage(Page.SCAN)
        }
        Remedy.CODE -> {
            hands.home()
            onPage(Page.CODE)
        }
        Remedy.ADDRESS -> {
            hands.other()
            onPage(Page.ADDRESS)
        }
        Remedy.FILE -> {
            hands.other()
            hands.share(Source.FILE)
        }
        Remedy.START_OVER -> {
            view.display?.let { hands.forget(it.id) }
            hands.home()
        }
        Remedy.APP_SETTINGS -> hands.systemSettings()
    }
    Buttons {
        message.remedies.forEachIndexed { i, (remedy, label) -> if (i == 0) BigButton(label) { act(remedy) } else SecondButton(label) { act(remedy) } }
    }
}

// ------------------------------------------------------------------ on the display

@Composable
internal fun MirrorCard(view: SendView, around: Around, hands: Hands, settings: PhoneSettings) {
    val camera = view.showing?.source == Source.CAMERA
    val held = view.showing?.held == true
    Head(view, around)
    Buttons {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SecondButton(if (held) "Go on" else "Pause", Modifier.weight(1f), if (held) Icon.PLAY else Icon.PAUSE) { hands.paused(!held) }
            if (camera && settings.canTurnCamera) SecondButton("Turn", Modifier.weight(1f), Icon.TURN, onClick = hands::turnCamera)
        }
        BigButton(if (camera) "Stop the camera" else "Stop sharing", icon = Icon.STOP, stops = true, onClick = hands::stop)
    }
    if (!camera) {
        Hair()
        val facts = listOfNotNull("The sound stays on this ${around.device}.".takeIf { !settings.sharesSound }, "Netflix, Disney+ and other protected video stays black.")
        Body(facts.joinToString(" "), Modifier.padding(horizontal = MARGIN, vertical = 14.dp), Kinds.small(LocalPaper.current.soft))
    }
}

@Composable
internal fun RemoteCard(view: SendView, around: Around, hands: Hands, now: () -> Long) {
    val playing = view.playing ?: return WaitingCard(view, around, hands)
    val paper = LocalPaper.current
    val (state, body) = heading(view, around)
    val moves = playing.duration != null || playing.live
    if (playing.ours && playing.title != null) Head(playing.title!!, if (body.isEmpty()) state else "$state. $body", line(view, around)) else Head(state, body, line(view, around))
    val duration = playing.duration
    if (duration != null && duration > 0 && playing.state != PlaybackState.ENDED) {
        var at by remember { mutableLongStateOf(playing.positionAt(now())) }
        // Where a finger has put it. The display takes a moment to follow, and until then it must not jump back.
        var wanted by remember { mutableStateOf<Long?>(null) }
        val still = LocalInspectionMode.current
        LaunchedEffect(playing) {
            wanted = null
            while (!still) {
                at = playing.positionAt(now())
                delay(500)
            }
        }
        val here = wanted ?: at
        Column(Modifier.padding(horizontal = MARGIN)) {
            if (playing.seekable) {
                Slider(
                    here / duration.toFloat(), "Position", "${spokenTime(here)} of ${spokenTime(duration)}",
                    onChange = { wanted = (it * duration).toLong() },
                    onDone = {
                        wanted = (it * duration).toLong()
                        hands.seek((it * duration).toLong())
                    },
                )
            }
            Row {
                BasicText(clock(here, duration), style = Kinds.small(paper.soft))
                Spacer(Modifier.weight(1f))
                BasicText(clock(duration), style = Kinds.small(paper.soft))
            }
        }
    }
    if (moves && playing.state != PlaybackState.ENDED) {
        Row(Modifier.fillMaxWidth().padding(vertical = if (LocalLow.current) 0.dp else 10.dp), Arrangement.Center, Alignment.CenterVertically) {
            @Composable
            fun jump(by: Long, text: String, label: String) = Box(Modifier.width(84.dp).height(60.dp).pressable(label, shade = false) { hands.seek((playing.positionAt(now()) + by).coerceAtLeast(0)) }, Alignment.Center) {
                BasicText(text, style = Kinds.row(paper.text))
            }
            if (playing.seekable) jump(-10_000, "−10", "Back 10 seconds")
            Box(
                Modifier.padding(horizontal = 14.dp).size(if (LocalLow.current) 50.dp else 68.dp).pressable(if (playing.isRunning) "Pause" else "Play", shade = false) { hands.paused(playing.isRunning) }.clip(CircleShape).background(paper.text),
                Alignment.Center,
            ) { Icon(if (playing.isRunning) Icon.PAUSE else Icon.PLAY, paper.ground, size = 32.dp) }
            if (playing.seekable) jump(10_000, "+10", "Forward 10 seconds")
        }
    }
    if (!playing.isPicture) {
        Row(Modifier.padding(start = MARGIN - 10.dp, end = MARGIN, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(if (playing.muted) Icon.MUTED else Icon.LOUD, if (playing.muted) "Sound on" else "Sound off", paper.text) { hands.volume(muted = !playing.muted) }
            Spacer(Modifier.width(8.dp))
            val level = if (playing.muted) 0 else playing.level
            Slider(level / 100f, "Volume", "$level per cent", Modifier.weight(1f), onDone = { hands.volume((it * 100).roundToInt(), false) })
        }
    }
    Buttons(top = !playing.isPicture) {
        if (playing.ours) BigButton("Stop", icon = Icon.STOP, stops = true, onClick = hands::stop)
        else SecondButton("Stop it", icon = Icon.STOP, onClick = hands::stop)
    }
    OtherThings(view, hands)
}

/** What to show in place of what is on now. */
@Composable
private fun OtherThings(view: SendView, hands: Hands) {
    fun takes(mode: CastMode) = view.modes?.contains(mode) != false
    Cells {
        if (takes(CastMode.Mirror)) add(Cell(Icon.SEND, "Screen", "Share this screen instead") { hands.share(Source.SCREEN) })
        if (takes(CastMode.File)) {
            add(Cell(Icon.PHOTO, "Photo", "Show a photo or a video instead") { hands.pickPhoto() })
            add(Cell(Icon.FILE, "File", "Play a file instead") { hands.share(Source.FILE) })
        }
        if (takes(CastMode.Mirror)) add(Cell(Icon.CAMERA, "Camera", "Show the camera instead") { hands.share(Source.CAMERA) })
    }
}
