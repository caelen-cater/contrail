package sh.contrail.tv

import android.app.Application
import android.graphics.BitmapFactory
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import com.github.takahirom.roborazzi.captureRoboImage
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.contrail.core.DeviceKind
import sh.contrail.engine.CardShape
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
import sh.contrail.sky.Scene
import sh.contrail.sky.World

/**
 * Pictures of what stands in front of the sky, made on a computer without a television. Look at them in
 * tv/build/pictures. The skies come from `./gradlew :sky:paint`, and without them the ground is plain.
 */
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

    @Composable
    private fun Sky(name: String) {
        val file = File(System.getProperty("contrail.skies"), "$name.png")
        val image = remember(name) { if (file.exists()) BitmapFactory.decodeFile(file.path).asImageBitmap() else null }
        if (image != null) Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) else Box(Modifier.fillMaxSize().background(Color(0xFF4A7AB0)))
    }

    /** The home screen, with everything in its place. */
    @Composable
    private fun Home(sky: String, hour: Double, view: View = home, settings: Settings = this.settings, front: @Composable () -> Unit = {}) = Measured {
        val noon = ZonedDateTime.of(2026, 12, 25, hour.toInt(), (hour % 1 * 60).toInt(), 0, 0, ZoneId.systemDefault()).toInstant().toEpochMilli()
        val look = remember { Scene.guess(World(noon, lat = 41.88, lon = -87.63, weather = view.weather?.let { World.Report(it.code, it.cloud, it.wind, 240.0) }, hour = hour)) }
        val motion = remember { FaceMotion() }
        LaunchedEffect(Unit) { motion.show() }
        Box(Modifier.fillMaxSize()) {
            Sky(sky)
            Face(view, settings, look, motion, now = noon)
            front()
        }
    }

    @Test
    fun `home by day`() = picture("home-day") { Home("noon", 13.0) }

    @Test
    fun `home in the evening`() = picture("home-evening") { Home("evening", 18.5) }

    @Test
    fun `home at night`() = picture("home-night") { Home("night", 22.5, home.copy(weather = fair.copy(isDay = false))) }

    @Test
    fun `home with everything on it`() = picture("home-detailed") {
        Home("dusk", 19.2, home.copy(weather = fair.copy(isDay = false)), settings.copy(card = CardShape.WIDE, showDate = true, weather = WeatherDetail.DETAILED))
    }

    @Test
    fun `home with a server of one's own`() {
        val own = "https://192.168.1.5:8443/c/mfrggzdfmztwq2lknnwg?r=192.168.1.5%3A8443#k=AAECAwQFBgcICQoLDA0ODw"
        picture("home-own-server") { Home("noon", 11.18, home.copy(pairing = pairing.copy(site = "https://192.168.1.5:8443", url = own, qr = QrMatrix.of(own)))) }
    }

    @Test
    fun `home without a connection`() = picture("home-offline") {
        Home("rain", 15.0, home.copy(pairing = View.Pairing(null, "contrail.sh", null, null, View.Problem.OFFLINE), weather = fair.copy(code = 63, cloud = 100)))
    }

    @Test
    fun `someone new`() = picture("prompt") {
        Home("noon", 13.0) { Prompt(View.Approval(1, "Sam's laptop", DeviceKind.Laptop, null, SystemClock.elapsedRealtime() + 60_000, 0), { _, _ -> }) }
    }

    @Test
    fun `someone new and no remote yet`() = picture("prompt-number") {
        Home("evening", 18.5) { Prompt(View.Approval(1, "Sam's laptop", DeviceKind.Laptop, "47", SystemClock.elapsedRealtime() + 60_000, 2), { _, _ -> }) }
    }

    private val film = View.Cast("Sam's laptop", "Moonrise Kingdom", live = false, soundOnly = false, paused = true, busy = false, position = 2_143_000, duration = 5_640_000, at = 0)

    @Test
    fun `a film that is paused`() = picture("cast-controls") {
        Cast {
            Controls(film, Modifier.align(Alignment.BottomStart).padding(with(LocalMeasures.current) { 4.vmin }))
            Corner(pairing, Modifier.align(Alignment.BottomEnd).padding(with(LocalMeasures.current) { 4.vmin }))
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
            Sky("morning")
            content()
        }
    }

    @Test
    fun `the settings`() = panel("settings") { MainPage(home, settings, emptyList()) }

    private fun panel(name: String, page: @Composable () -> Unit) = picture(name) { Home("noon", 13.0) { SettingsFrame { page() } } }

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
