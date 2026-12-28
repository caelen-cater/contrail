package sh.contrail.phone.ui

import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.SendView
import sh.contrail.shared.design.Cut
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.design.type
import sh.contrail.shared.display.Ink
import sh.contrail.sky.Look

/**
 * The whole app, made as the home screen of a display is: the living sky behind everything, a name at the top left, and
 * one card low on it. On a wide screen the card stands low on the right, where a display has its own.
 *
 * [sky] fills the background, and [picture] what is shown on the display, where there is something to see of it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhoneScreen(
    view: SendView,
    page: Page,
    around: Around,
    look: Look,
    hands: Hands,
    onPage: (Page) -> Unit,
    modifier: Modifier = Modifier,
    only: String? = null,
    onOnly: (String?) -> Unit = {},
    settings: PhoneSettings = PhoneSettings(),
    now: () -> Long = { 0 },
    sky: @Composable () -> Unit,
    picture: (@Composable () -> Unit)? = null,
) = Papered {
    BoxWithConstraints(modifier.fillMaxSize()) {
        val low = maxHeight < 480.dp
        val wide = maxWidth >= 600.dp || low
        val scanning = page == Page.SCAN
        val cover = remember { MutableTransitionState(picture != null) }
        cover.targetState = picture != null
        // Nobody sees the sky behind a picture that is all there, and painting it costs something.
        if (!(cover.isIdle && cover.currentState)) sky()
        AnimatedVisibility(cover, enter = fadeIn(tween(Tokens.Motion.arrive)), exit = fadeOut(tween(Tokens.Motion.depart))) {
            var last by remember { mutableStateOf(picture) }
            if (picture != null) last = picture
            Box(Modifier.fillMaxSize().background(Color.Black)) { last?.invoke() }
        }
        val onPicture = picture != null || scanning
        AnimatedVisibility(onPicture, enter = fadeIn(), exit = fadeOut()) {
            Box(Modifier.fillMaxWidth().height(140.dp).background(Brush.verticalGradient(0f to Color.Black.copy(alpha = .55f), 1f to Color.Transparent)))
        }

        // What is known is there a moment after the app is. Then the card comes up, once.
        val still = LocalInspectionMode.current
        val come = remember { Animatable(if (still) 1f else 0f) }
        LaunchedEffect(view.ready) { if (view.ready) come.animateTo(1f, tween(Tokens.Motion.arrive, easing = Tokens.Motion.easeOut)) }
        if (!view.ready) return@BoxWithConstraints

        val edge = if (low) 16.dp else if (wide) 28.dp else 12.dp
        TopBar(view, page, look, onPicture, hands, onPage, Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
            // On a phone on its side the card reaches up to where the settings would be.
            .then(if (low) Modifier.padding(end = 404.dp + edge) else Modifier).padding(horizontal = if (wide) edge else 20.dp, vertical = if (wide) 18.dp else 8.dp))

        Card(
            Modifier
                .graphicsLayer {
                    alpha = come.value
                    translationY = (1 - come.value) * 48.dp.toPx()
                }
                .align(if (wide) Alignment.BottomEnd else Alignment.BottomCenter)
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(start = edge, end = edge, bottom = edge, top = if (low) edge else 64.dp)
                .widthIn(max = if (wide) 404.dp else 460.dp),
        ) {
            val panel = Panel(view.scene, page, view.display?.id)
            // A keyboard can still be on its way when the code has gone, and comes back by itself after a question of the system.
            val window = LocalActivity.current?.window
            val root = LocalView.current
            val typing = WindowInsets.isImeVisible
            LaunchedEffect(panel.takesText, typing) {
                if (window != null && typing && !panel.takesText) WindowCompat.getInsetsController(window, root).hide(WindowInsetsCompat.Type.ime())
            }
            AnimatedContent(
                panel,
                transitionSpec = {
                    (fadeIn(tween(240, 70)) togetherWith fadeOut(tween(90))).using(SizeTransform(clip = false) { _, _ -> tween(Tokens.Motion.depart, easing = Tokens.Motion.easeOut) })
                },
                contentAlignment = Alignment.BottomCenter,
                label = "card",
            ) { panel ->
                // What is leaving keeps the words that it had.
                val last = remember { arrayOf(view) }
                if (panel.scene == view.scene) last[0] = view
                val shown = last[0]
                CompositionLocalProvider(LocalLow provides low) {
                    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) { Contents(panel, shown, around, hands, onPage, only, onOnly, settings, now) }
                }
            }
        }
    }
}

/** What decides which card there is. */
private data class Panel(val scene: Scene, val page: Page, val display: String?) {
    val takesText get() = page == Page.CODE || page == Page.ADDRESS || page == Page.NAME || page == Page.SERVER || (page == Page.MAIN && scene == Scene.NUMBER)
}

@Composable
private fun Contents(panel: Panel, view: SendView, around: Around, hands: Hands, onPage: (Page) -> Unit, only: String?, onOnly: (String?) -> Unit, settings: PhoneSettings, now: () -> Long) {
    when (panel.page) {
        Page.SCAN -> ScanCard(settings.mayScan, settings.strayCode, hands, onPage)
        Page.CODE -> CodeCard(view, only, around, hands)
        Page.ADDRESS -> AddressCard(view, hands, onPage)
        Page.SETTINGS -> SettingsCard(view, around, hands, onPage)
        Page.NAME -> NameCard(view, around, hands, onPage)
        Page.SERVER -> ServerCard(settings.relay, hands, onPage)
        Page.DISPLAYS -> DisplaysCard(view, hands)
        Page.ABOUT -> AboutCard(settings.version)
        Page.MAIN -> when (panel.scene) {
            Scene.HOME -> HomeCard(view, around, hands, onPage, onOnly)
            Scene.SEVERAL -> SeveralCard(view, around, hands)
            Scene.READY -> ReadyCard(view, around, hands, onPage, settings)
            Scene.CHOOSING, Scene.QUEUE, Scene.SENDING -> WaitingCard(view, around, hands)
            Scene.APPROVE -> ApproveCard(view, around, hands, now)
            Scene.NUMBER -> NumberCard(view, around, hands, now)
            Scene.REPLACE -> ReplaceCard(view, around, hands)
            Scene.MIRROR -> MirrorCard(view, around, hands, settings)
            Scene.REMOTE -> RemoteCard(view, around, hands, now)
            Scene.TROUBLE -> TroubleCard(view, around, hands, onPage)
        }
    }
}

/** What the screens need to know about this device. */
data class PhoneSettings(
    val relay: String = "contrail.sh",
    val sound: Boolean = false,
    /** The person wants the sound to go along, and the system does not even ask them about it any more. */
    val soundBlocked: Boolean = false,
    val version: String = "",
    val mayScan: Boolean = true,
    /** The scanner has read something that is not the code of a display. */
    val strayCode: Boolean = false,
    val canTurnCamera: Boolean = false,
    /** Whether the sound of this device goes with the screen that is shared now. */
    val sharesSound: Boolean = false,
)

/** The mark on the start screen, and the name of the display where its own home screen has it. */
@Composable
private fun TopBar(view: SendView, page: Page, look: Look, onPicture: Boolean, hands: Hands, onPage: (Page) -> Unit, modifier: Modifier) {
    val ink = remember(look) { Ink.on(look, null) }
    val colour = if (onPicture) Color.White else ink.name
    val halo = if (onPicture) Color.Black.copy(alpha = .4f) else ink.nameHalo
    val start = page == Page.MAIN && (view.scene == Scene.HOME || view.scene == Scene.SEVERAL)
    // A cast that comes from here would end with a step back, and the button that stops it says so.
    val held = page == Page.MAIN && (view.scene == Scene.MIRROR || view.showing?.needsUs == true)
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        if (start) {
            Logo(colour, Modifier.semantics { contentDescription = "Contrail" })
            Spacer(Modifier.weight(1f))
            IconButton(Icon.SETTINGS, "Settings", colour, Modifier.offset(x = 10.dp)) { onPage(Page.SETTINGS) }
        } else {
            if (!held) {
                IconButton(Icon.BACK, "Back", colour, Modifier.offset(x = (-12).dp)) {
                    when (page) {
                        Page.MAIN -> hands.home()
                        else -> onPage(back(page))
                    }
                }
            }
            val name = if (page == Page.MAIN || page == Page.ADDRESS) view.display?.name.orEmpty() else ""
            BasicText(
                name, Modifier.weight(1f).offset(x = if (held) 2.dp else (-12).dp),
                style = type(Kinds.row(colour).fontSize, colour, 600, 108f, Cut.LABEL, line = 1.2).copy(shadow = Shadow(halo, Offset.Zero, 24f)),
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** The page that one step back leads to. */
fun back(page: Page): Page = when (page) {
    Page.NAME, Page.SERVER, Page.DISPLAYS, Page.ABOUT -> Page.SETTINGS
    else -> Page.MAIN
}
