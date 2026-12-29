package sh.contrail.phone

import android.app.Application
import android.os.SystemClock
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import java.io.File
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.Locale
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.contrail.core.CastMode
import sh.contrail.core.DeviceKind
import sh.contrail.core.PlaybackState
import sh.contrail.engine.Outlook
import sh.contrail.engine.Place
import sh.contrail.engine.QrMatrix
import sh.contrail.engine.Settings
import sh.contrail.engine.View
import sh.contrail.engine.Weather
import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.Display
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.LiveFeed
import sh.contrail.engine.sending.Playing
import sh.contrail.engine.sending.Reason
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.SendView
import sh.contrail.engine.sending.Showing
import sh.contrail.engine.sending.Source
import sh.contrail.engine.sending.Wish
import sh.contrail.phone.ui.Around
import sh.contrail.phone.ui.Frame
import sh.contrail.phone.ui.Hands
import sh.contrail.phone.ui.Page
import sh.contrail.phone.ui.PhoneScreen
import sh.contrail.phone.ui.PhoneSettings
import sh.contrail.phone.ui.StillPicture
import sh.contrail.phone.ui.flight
import sh.contrail.shared.design.Measured
import sh.contrail.shared.display.Face
import sh.contrail.shared.display.FaceMotion
import sh.contrail.shared.display.Ink
import sh.contrail.shared.display.Prompt
import sh.contrail.shared.display.worldOf
import sh.contrail.shared.sky.Pictures

/** Pictures of every screen, made on a computer without a phone. Look at them in phone/build/pictures. The skies are the finished ones that the app has with it. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class)
class PicturesTest {
    private enum class Shape(val qualifiers: String) {
        PHONE("w412dp-h892dp-port-notnight-xhdpi"),
        PHONE_DARK("w412dp-h892dp-port-night-xhdpi"),
        SMALL("w340dp-h600dp-port-notnight-xhdpi"),
        SIDEWAYS("w800dp-h360dp-land-notnight-xhdpi"),
        TABLET("w1200dp-h800dp-land-notnight-xhdpi"),
        TABLET_DARK("w1200dp-h800dp-land-night-xhdpi"),
        TABLET_UPRIGHT("w800dp-h1200dp-port-notnight-xhdpi"),
    }

    private val hours = mapOf("noon" to 13.0, "evening" to 18.5, "dusk" to 19.2, "night" to 22.5, "morning" to 6.6, "rain" to 10.0)
    private val kitchen = Display("a", "Kitchen TV", DeviceKind.Tv, known = true, nearby = true, half = "K7")
    private val lobby = Display("c", "Lobby", null, known = false, nearby = true, half = "7Q")
    private val start = SendView(ready = true, scene = Scene.HOME, site = "contrail.sh", me = "Pixel 9", codeLength = 6, modes = listOf(CastMode.Url, CastMode.Mirror, CastMode.File))
    private val known = start.copy(displays = listOf(kitchen, Display("b", "Meeting room 2", DeviceKind.Display, known = true, nearby = false, half = null), lobby))
    private val there = start.copy(scene = Scene.READY, display = kitchen, found = true)
    private val film = Playing(PlaybackState.PLAYING, CastMode.Url, true, "Pixel 9", "Big Buck Bunny", "video/mp4", 596_000, 83_000, 0, live = false, seekable = true, level = 45, muted = false, hidden = null)

    private object Nothing : LiveFeed {
        override fun close() {}
    }

    private fun mirror(source: Source, held: Boolean = false) = there.copy(scene = Scene.MIRROR, showing = Showing(source, null, Content.Live(source, Nothing), held, needsUs = true))

    private val assets = RuntimeEnvironment.getApplication().assets
    private val quiet = Pictures(assets, Pictures.Pack.QUIET)
    private val display = Pictures(assets)

    /** The sky of an hour for the shape that the device has now. */
    private fun Pictures.at(hour: Double, weather: Weather? = null): Pictures.Picture {
        val size = RuntimeEnvironment.getApplication().resources.displayMetrics
        val world = worldOf(weather, Settings(place = Place("Chicago", 41.88, -87.63, "US"), view = Outlook.GROUND)).copy(hour = hour)
        return checkNotNull(paint(world.at(0), size.widthPixels, size.heightPixels))
    }

    @Composable
    private fun Sky(picture: Pictures.Picture) = Image(picture.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)

    /** Something that a camera could see. */
    @Composable
    private fun Outside() = Sky(remember { display.at(16.0, Weather(95, true, 14.2, false, 17.0, 8.0, 80, 14.0, 240)) })

    private fun screen(
        name: String, view: SendView, page: Page = Page.MAIN, sky: String = "noon", shapes: List<Shape> = listOf(Shape.PHONE, Shape.PHONE_DARK),
        only: String? = null, settings: PhoneSettings = PhoneSettings(version = "0.1.0"), behind: @Composable () -> Unit = {}, picture: (@Composable () -> Unit)? = null,
    ) {
        for (shape in shapes) {
            RuntimeEnvironment.setQualifiers("en-rGB-${shape.qualifiers}")
            val outside = quiet.at(hours.getValue(sky))
            captureRoboImage(File(System.getProperty("contrail.pictures"), "$name-${shape.name.lowercase()}.png").path) {
                // In a picture nothing moves.
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    PhoneScreen(
                        view, page, Around(if (shape.name.startsWith("TABLET")) "tablet" else "phone", LocalTime.of(16, 6), Locale.UK), Ink.on(outside.look), object : Hands {}, onPage = {},
                        only = only, settings = settings, picture = picture,
                        sky = {
                            Sky(outside)
                            behind()
                        },
                    )
                }
            }
        }
    }

    private val all = Shape.entries

    @Test
    fun `the first start`() = screen("start", start, sky = "evening", shapes = all)

    @Test
    fun `displays that are known, and one that is not`() = screen("home", known, shapes = all)

    @Test
    fun `displays at night`() = screen("home-night", known, sky = "night")

    @Test
    fun `something from another app`() = screen("home-shared", known.copy(wish = Wish(Source.FILE, "Harbour at dawn.mp4", true)), sky = "morning", shapes = listOf(Shape.PHONE))

    @Test
    fun `typing a code`() = screen("code", start, Page.CODE)

    @Test
    fun `half of a code is known already`() = screen("code-nearby", known, Page.CODE, only = "c", sky = "evening", shapes = listOf(Shape.PHONE, Shape.TABLET))

    @Test
    fun `a code that did not work`() = screen("code-wrong", known.copy(codeFailure = Failure(Reason.CODE_UNKNOWN)), Page.CODE, only = "c", shapes = listOf(Shape.PHONE, Shape.PHONE_DARK, Shape.SIDEWAYS))

    @Test
    fun `several displays with one code`() = screen("several", start.copy(scene = Scene.SEVERAL, several = listOf(kitchen, lobby)), shapes = listOf(Shape.PHONE))

    @Test
    fun `what to show`() = screen("ready", there, shapes = all)

    @Test
    fun `what to show at dusk`() = screen("ready-dusk", there, sky = "dusk", settings = PhoneSettings(sound = true))

    @Test
    fun `a link`() = screen("address", there, Page.ADDRESS)

    @Test
    fun `on the way`() = screen("sending", there.copy(scene = Scene.SENDING, wish = Wish(Source.SCREEN, null, true)))

    @Test
    fun `a file that is still being read`() = screen("sending-reading", there.copy(scene = Scene.SENDING, wish = Wish(Source.FILE, "Harbour at dawn.heic", false)), shapes = listOf(Shape.PHONE, Shape.PHONE_DARK))

    @Test
    fun `the system says no to the sound`() = screen("ready-sound-blocked", there, sky = "evening", settings = PhoneSettings(soundBlocked = true), shapes = listOf(Shape.PHONE, Shape.PHONE_DARK, Shape.SMALL, Shape.SIDEWAYS, Shape.TABLET))

    @Test
    fun `someone has to say yes`() = screen("approve", there.copy(scene = Scene.APPROVE, askedUntil = 41_000), sky = "evening", shapes = all)

    @Test
    fun `a number to type`() = screen("number", there.copy(scene = Scene.NUMBER, askedUntil = 52_000), shapes = listOf(Shape.PHONE, Shape.PHONE_DARK, Shape.TABLET))

    @Test
    fun `not that number`() = screen("number-wrong", there.copy(scene = Scene.NUMBER, askedUntil = 30_000, numberWrong = true), shapes = listOf(Shape.PHONE))

    @Test
    fun `someone else is on it`() = screen("replace", there.copy(scene = Scene.REPLACE, replace = "Ana’s laptop"), sky = "rain")

    @Test
    fun `the screen is shared`() = screen("mirror", mirror(Source.SCREEN), shapes = all)

    @Test
    fun `the screen takes off`() = screen(
        "mirror-flight", mirror(Source.SCREEN), sky = "evening", shapes = listOf(Shape.PHONE, Shape.TABLET, Shape.TABLET_UPRIGHT),
        behind = { Canvas(Modifier.fillMaxSize()) { flight(.8f, 1f, Ink.LIGHT) } },
    )

    @Test
    fun `the camera is shared`() = screen("camera", mirror(Source.CAMERA), settings = PhoneSettings(canTurnCamera = true), shapes = listOf(Shape.PHONE, Shape.TABLET)) { Outside() }

    @Test
    fun `a film`() = screen("remote", there.copy(scene = Scene.REMOTE, playing = film), sky = "evening", shapes = all)

    @Test
    fun `a photo`() = screen(
        "photo", there.copy(scene = Scene.REMOTE, playing = film.copy(title = "Harbour", mime = "image/jpeg", duration = null, seekable = false), showing = Showing(Source.FILE, "Harbour.jpg", Content.Link("", ""), false, needsUs = true)),
        shapes = listOf(Shape.PHONE, Shape.PHONE_DARK, Shape.TABLET),
    ) { StillPicture(remember { display.at(9.0, Weather(45, true, 6.0, false, 9.0, 2.0, 100, 4.0, 240)) }.image) }

    @Test
    fun `what somebody else shows`() = screen("remote-theirs", there.copy(scene = Scene.REMOTE, playing = film.copy(ours = false, owner = "Ana’s laptop", state = PlaybackState.PAUSED)), shapes = listOf(Shape.PHONE))

    @Test
    fun `what went wrong`() = screen("trouble", there.copy(scene = Scene.TROUBLE, failure = Failure(Reason.NO_ANSWER)), sky = "rain", shapes = all)

    @Test
    fun `the scanner`() = screen("scan", start, Page.SCAN, shapes = listOf(Shape.PHONE, Shape.TABLET)) {
        Outside()
        Frame()
    }

    @Test
    fun `no camera to scan with`() = screen("scan-blocked", start, Page.SCAN, settings = PhoneSettings(mayScan = false), shapes = listOf(Shape.PHONE))

    @Test
    fun `the settings`() = screen("settings", known, Page.SETTINGS, shapes = all)

    @Test
    fun `the name of this device`() = screen("settings-name", known, Page.NAME, shapes = listOf(Shape.PHONE))

    @Test
    fun `the server`() = screen("settings-server", known, Page.SERVER, shapes = listOf(Shape.PHONE, Shape.PHONE_DARK))

    @Test
    fun `the displays that are known`() = screen("settings-displays", known, Page.DISPLAYS, shapes = listOf(Shape.PHONE))

    @Test
    fun `about the app`() = screen("settings-about", known, Page.ABOUT, shapes = listOf(Shape.PHONE))

    @Test
    fun `for eyes that want large letters`() {
        RuntimeEnvironment.setFontScale(1.7f)
        try {
            screen("large-home", known, shapes = listOf(Shape.PHONE))
            screen("large-ready", there, shapes = listOf(Shape.PHONE))
            screen("large-remote", there.copy(scene = Scene.REMOTE, playing = film), shapes = listOf(Shape.PHONE))
        } finally {
            RuntimeEnvironment.setFontScale(1f)
        }
    }

    /** What stands in front of the sky is the same as on a television, on a screen that stands upright too. */
    @Test
    fun `this device as a display`() {
        val link = "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=AAECAwQFBgcICQoLDA0ODw"
        val display = View(name = "Sam’s tablet", pairing = View.Pairing(listOf("K7", "4M9X"), "contrail.sh", link, QrMatrix.of(link), null), weather = Weather(2, true, 14.2, false, 17.0, 8.0, 40, 14.0, 240))
        for ((shape, asks) in listOf(Shape.PHONE to false, Shape.PHONE to true, Shape.SIDEWAYS to true, Shape.TABLET to false, Shape.TABLET_UPRIGHT to true)) {
            RuntimeEnvironment.setQualifiers("en-rGB-${shape.qualifiers}")
            val hour = ZonedDateTime.of(2026, 12, 25, 18, 30, 0, 0, ZoneId.systemDefault()).toInstant().toEpochMilli()
            val outside = this.display.at(18.5, display.weather)
            captureRoboImage(File(System.getProperty("contrail.pictures"), "display-${if (asks) "asks-" else ""}${shape.name.lowercase()}.png").path) {
                Measured {
                    val motion = remember { FaceMotion() }
                    LaunchedEffect(Unit) { motion.show() }
                    Box(Modifier.fillMaxSize()) {
                        Sky(outside)
                        Face(display, Settings(name = "Sam’s tablet"), outside.look, motion, now = hour, frost = outside.blurred)
                        if (asks) Prompt(View.Approval(1, "Ana’s laptop", DeviceKind.Laptop, null, SystemClock.elapsedRealtime() + 60_000, 0), { _, _ -> })
                    }
                }
            }
        }
    }
}
