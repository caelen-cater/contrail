package sh.contrail.tv

import android.app.Application
import android.os.SystemClock
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import com.github.takahirom.roborazzi.captureRoboImage
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.contrail.core.DeviceKind
import sh.contrail.engine.CardShape
import sh.contrail.engine.Outlook
import sh.contrail.engine.Place
import sh.contrail.engine.QrMatrix
import sh.contrail.engine.Settings
import sh.contrail.engine.View
import sh.contrail.engine.Weather
import sh.contrail.engine.WeatherDetail
import sh.contrail.shared.design.LocalMeasures
import sh.contrail.shared.design.Measured
import sh.contrail.shared.display.Controls
import sh.contrail.shared.display.Corner
import sh.contrail.shared.display.CurtainLabel
import sh.contrail.shared.display.Face
import sh.contrail.shared.display.FaceMotion
import sh.contrail.shared.display.NoticePane
import sh.contrail.shared.display.Prompt
import sh.contrail.shared.display.Question
import sh.contrail.shared.display.words
import sh.contrail.shared.display.worldOf
import sh.contrail.shared.sky.Pictures

/** Pictures of the screens, made on a computer without a television. Look at them in tv/build/pictures. The skies are the finished ones that the app has with it. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "en-rUS-w960dp-h540dp-land-xhdpi", application = Application::class)
class PicturesTest {
    private val link = "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=AAECAwQFBgcICQoLDA0ODw"
    private val pairing = View.Pairing(listOf("K7", "4M9X"), "contrail.sh", link, QrMatrix.of(link), null)
    private val fair = Weather(2, true, 14.2, false, 17.0, 8.0, 40, 14.0, 240)
    private val home = View(name = "Kitchen TV", pairing = pairing, weather = fair)
    private val settings = Settings(name = "Kitchen TV", place = Place("Chicago", 41.88, -87.63, "US"))

    private fun picture(name: String, content: @Composable () -> Unit) =
        captureRoboImage(File(System.getProperty("contrail.pictures"), "$name.png").path) { content() }

    private val pictures = Pictures(RuntimeEnvironment.getApplication().assets)

    /** The sky of an hour, as a display has it that cannot draw it. */
    private fun sky(hour: Double, weather: Weather?, view: Outlook) =
        checkNotNull(pictures.paint(worldOf(weather, settings.copy(view = view)).copy(hour = hour).at(0), 1920, 1080))

    @Composable
    private fun Sky(picture: Pictures.Picture) = Image(picture.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)

    /** The home screen, with everything in its place. */
    @Composable
    private fun Home(hour: Double, view: View = home, settings: Settings = this.settings, from: Outlook = Outlook.GROUND, front: @Composable () -> Unit = {}) = Measured {
        val noon = ZonedDateTime.of(2026, 12, 25, hour.toInt(), (hour % 1 * 60).toInt(), 0, 0, ZoneId.systemDefault()).toInstant().toEpochMilli()
        val sky = remember { sky(hour, view.weather, from) }
        val motion = remember { FaceMotion() }
        LaunchedEffect(Unit) { motion.show() }
        Box(Modifier.fillMaxSize()) {
            Sky(sky)
            Face(view, settings, sky.look, motion, now = noon, frost = sky.blurred)
            front()
        }
    }

    /** The same moments as the pictures of the receiver for Linux in docs/home-screens. */
    @Test
    fun `home by day`() = picture("home-day") { Home(14.2) }

    @Test
    fun `home in the evening`() = picture("home-evening") { Home(18.5) }

    @Test
    fun `home at night`() = picture("home-night") { Home(21.4, home.copy(weather = fair.copy(isDay = false))) }

    /** Many cheap televisions draw their apps with these. */
    @Test
    @Config(qualifiers = "en-rUS-w960dp-h540dp-land-tvdpi")
    fun `home on a television with 720 lines`() = picture("home-720") { Home(14.2) }

    @Test
    fun `home above the clouds`() {
        for ((name, hour) in mapOf("day" to 15.4, "evening" to 18.55, "night" to 21.6)) picture("above-$name") { Home(hour, from = Outlook.ABOVE) }
    }

    /** Every weather that there are pictures of, by day and in the evening light. */
    @Test
    fun `home in every weather`() {
        val codes = mapOf("clear" to (0 to 2), "overcast" to (3 to 100), "fog" to (45 to 100), "rain" to (63 to 100), "snow" to (73 to 100), "thunder" to (95 to 90))
        for ((name, code) in codes) for ((when_, hour) in mapOf("day" to 13.2, "evening" to 18.3, "night" to 22.0)) {
            picture("weather-$name-$when_") { Home(hour, home.copy(weather = fair.copy(code = code.first, cloud = code.second, isDay = hour < 19))) }
        }
    }

    @Test
    fun `home with everything on it`() = picture("home-detailed") {
        Home(19.2, home.copy(weather = fair.copy(isDay = false)), settings.copy(card = CardShape.WIDE, showDate = true, weather = WeatherDetail.DETAILED))
    }

    @Test
    fun `home with a server of one's own`() {
        val own = "https://192.168.1.5:8443/c/mfrggzdfmztwq2lknnwg?r=192.168.1.5%3A8443#k=AAECAwQFBgcICQoLDA0ODw"
        picture("home-own-server") { Home(11.18, home.copy(pairing = pairing.copy(site = "https://192.168.1.5:8443", url = own, qr = QrMatrix.of(own)))) }
    }

    @Test
    fun `home without a connection`() = picture("home-offline") {
        Home(15.0, home.copy(pairing = View.Pairing(null, "contrail.sh", null, null, View.Problem.OFFLINE), weather = fair.copy(code = 63, cloud = 100)))
    }

    @Test
    fun `someone new`() = picture("prompt") {
        Home(13.0) { Prompt(View.Approval(1, "Sam's laptop", DeviceKind.Laptop, null, SystemClock.elapsedRealtime() + 60_000, 0), { _, _ -> }) }
    }

    @Test
    fun `someone new and no remote yet`() = picture("prompt-number") {
        Home(18.5) { Prompt(View.Approval(1, "Sam's laptop", DeviceKind.Laptop, "47", SystemClock.elapsedRealtime() + 60_000, 2), { _, _ -> }) }
    }

    private val film = View.Cast("Sam's laptop", "Moonrise Kingdom", live = false, soundOnly = false, paused = true, busy = false, position = 2_143_000, duration = 5_640_000, at = 0)

    @Test
    fun `a film that is paused`() = picture("cast-controls") {
        Cast {
            Controls(film, Modifier.align(Alignment.BottomStart).padding(with(LocalMeasures.current) { 4.vmin }))
            Corner(pairing, Modifier.align(Alignment.TopEnd).padding(with(LocalMeasures.current) { 4.vmin }))
        }
    }

    @Test
    fun `whether to stop`() = picture("cast-stop") {
        Cast { Question("Stop what Sam's laptop is showing?", "Stop", "Keep it on", {}, Modifier.align(Alignment.BottomCenter).padding(with(LocalMeasures.current) { 6.vmin })) }
    }

    @Test
    fun `what went wrong`() = picture("cast-notice") {
        Cast { NoticePane(words(View.Notice.LOAD), Modifier.align(Alignment.TopCenter).padding(with(LocalMeasures.current) { 6.vmin })) }
    }

    @Test
    fun `who is about to share`() = picture("cast-curtain") {
        Measured { Box(Modifier.fillMaxSize().background(Color.Black)) { CurtainLabel("Sam's laptop", Modifier.align(Alignment.Center)) } }
    }

    @Composable
    private fun Cast(content: @Composable BoxScope.() -> Unit) = Measured {
        Box(Modifier.fillMaxSize()) {
            Sky(remember { sky(7.4, null, Outlook.GROUND) })
            content()
        }
    }

    @Test
    fun `the settings`() = panel("settings") { MainPage(home, settings, emptyList()) }

    private fun panel(name: String, page: @Composable () -> Unit) = picture(name) { Home(13.0) { SettingsFrame { page() } } }

    @Test
    fun `the settings of the home screen`() = panel("settings-home") { HomePage(settings, {}, {}) }

    @Test
    fun `who may cast`() = panel("settings-who") { WhoPage(settings, {}) }

    @Test
    fun `where the display is`() = panel("settings-place") {
        TextPage("Where is this display?", PLACE_WORDS, "", "A town, such as Chicago", button = "Find") { null }
    }

    @Test
    fun `the server`() = panel("settings-server") { ServerPage(settings.copy(relay = "192.168.1.5:8443"), {}, {}) }

    @Test
    fun `about the app`() = panel("settings-about") { AboutPage {} }
}
