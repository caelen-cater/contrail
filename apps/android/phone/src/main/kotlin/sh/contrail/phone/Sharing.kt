package sh.contrail.phone

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.activity.compose.LocalActivity
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import sh.contrail.core.DeviceKind
import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.Links
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.SendView
import sh.contrail.phone.ui.Around
import sh.contrail.phone.ui.FilePicture
import sh.contrail.phone.ui.Flight
import sh.contrail.phone.ui.Hands
import sh.contrail.phone.ui.Page
import sh.contrail.phone.ui.PhoneScreen
import sh.contrail.phone.ui.PhoneSettings
import sh.contrail.phone.ui.Scanner
import sh.contrail.phone.ui.back
import sh.contrail.shared.display.Inks
import sh.contrail.shared.media.sending.CameraFeed
import sh.contrail.shared.media.sending.CameraPicture
import sh.contrail.shared.media.sending.ScreenFeed
import sh.contrail.shared.sky.SkyStage
import sh.contrail.shared.sky.SkyView
import sh.contrail.sky.World

/** Puts the screens together with what they show. */
@Composable
internal fun Sharing(phone: Phone, sky: SkyStage, page: Page, mayScan: Boolean, soundBlocked: Boolean, hands: Hands, onPage: (Page) -> Unit, onAway: () -> Unit) {
    val view by phone.desk.view.collectAsStateWithLifecycle()
    val settings by phone.settings.values.collectAsStateWithLifecycle()
    val sound by phone.choices.sound.collectAsStateWithLifecycle()
    var only by rememberSaveable { mutableStateOf<String?>(null) }
    /** The scanner has read a QR code that belongs to something else. */
    var stray by remember(page) { mutableStateOf(false) }
    val around = Around(if (phone.kind == DeviceKind.Tablet) "tablet" else "phone")

    // Getting to a display, by whatever way, is the end of looking for one.
    LaunchedEffect(view.display?.id) { if (view.display != null && (page == Page.CODE || page == Page.SCAN)) onPage(Page.MAIN) }

    val busy = view.scene == Scene.MIRROR || view.showing?.needsUs == true
    BackHandler(enabled = page != Page.MAIN || view.display != null || view.wish != null) {
        when {
            page != Page.MAIN -> onPage(back(page))
            // What comes from here goes on behind other apps. The button that stops it is on the card.
            busy -> onAway()
            view.scene in listOf(Scene.APPROVE, Scene.NUMBER, Scene.QUEUE, Scene.SENDING, Scene.REPLACE, Scene.CHOOSING) -> hands.cancel()
            else -> hands.home()
        }
    }

    val world = remember(settings.place) { staged(World(lat = settings.place?.lat, lon = settings.place?.lon)) }
    val seen by sky.look.collectAsStateWithLifecycle()
    val guess = remember(world, seen == null) { sky.guess() }
    val look = seen ?: guess
    val moves by sky.living.collectAsStateWithLifecycle()
    val inks = remember { Inks() }
    val ink = remember(look, moves) { inks.on(look, moves) }
    // What is filmed or sent from here needs this device more than the sky does, and so does a question that lies over the app.
    LifecycleResumeEffect(busy) {
        sky.still(busy)
        onPauseOrDispose { sky.still(true) }
    }
    val showing = view.showing
    val picture: (@Composable () -> Unit)? = when {
        page == Page.SCAN && mayScan -> ({ Scanner(onFound = { if (Links.find(it) != null) hands.code(it, null) else stray = true }) })
        page != Page.MAIN && page != Page.ADDRESS -> null
        else -> shown(view, phone)
    }

    val activity = LocalActivity.current
    val root = LocalView.current
    SideEffect {
        WindowCompat.getInsetsController(activity?.window ?: return@SideEffect, root).run {
            isAppearanceLightStatusBars = picture == null && !ink.deep
            isAppearanceLightNavigationBars = picture == null && !ink.dark
        }
    }

    PhoneScreen(
        view, page, around, ink, hands, onPage,
        only = only, onOnly = { only = it },
        settings = PhoneSettings(
            relay = settings.relay, sound = sound, soundBlocked = soundBlocked, version = BuildConfig.VERSION_NAME, mayScan = mayScan, strayCode = stray,
            canTurnCamera = ((showing?.content as? Content.Live)?.feed as? CameraFeed)?.canFlip == true,
            sharesSound = ((showing?.content as? Content.Live)?.feed as? ScreenFeed)?.hasSound == true,
        ),
        now = SystemClock::elapsedRealtime,
        sky = {
            SkyView(sky, world)
            // Behind the card, which it takes off from.
            Flight(showing?.content, ink)
        },
        picture = picture,
    )
}

/** What there is to see of what is on the display. This screen is not: it would show itself in itself without end. */
@Composable
private fun shown(view: SendView, phone: Phone): (@Composable () -> Unit)? {
    val content = (view.showing ?: return null).content
    val feed = (content as? Content.Live)?.feed
    return when {
        feed is CameraFeed -> ({ CameraPicture(feed, phone.media) })
        content is Content.File && content.file.mime?.let { it.startsWith("image/") || it.startsWith("video/") } == true -> ({ FilePicture(content.file) })
        else -> null
    }
}
