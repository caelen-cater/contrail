package sh.contrail.phone

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.pressKey
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.contrail.core.CastMode
import sh.contrail.core.DeviceKind
import sh.contrail.engine.sending.Display
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.SendView
import sh.contrail.phone.ui.Around
import sh.contrail.phone.ui.Hands
import sh.contrail.phone.ui.Page
import sh.contrail.phone.ui.PhoneScreen
import sh.contrail.phone.ui.PhoneSettings
import sh.contrail.phone.ui.SOUND_BLOCKED
import sh.contrail.sky.Scene as Sky
import sh.contrail.sky.World

/** A finger and a keyboard on the screens, without a phone. */
@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "en-rGB-w412dp-h892dp-xhdpi", application = Application::class)
class FingersTest {
    @get:Rule
    val rule = createComposeRule()

    private val asked = mutableListOf<String>()
    private var view by mutableStateOf(SendView(ready = true, scene = Scene.HOME, site = "contrail.sh", me = "Pixel 9", codeLength = 6))
    private var page by mutableStateOf(Page.MAIN)
    private var only by mutableStateOf<String?>(null)
    private var settings by mutableStateOf(PhoneSettings())

    private val hands = object : Hands {
        override fun code(text: String, only: String?) {
            asked += "code $text${only?.let { " on $it" } ?: ""}"
        }

        // The desk answers every letter with a view, which must not disturb whoever is typing.
        override fun typing() {
            view = view.copy(codeFailure = null)
        }

        override fun systemSettings() {
            asked += "settings of the system"
        }

        override fun number(text: String) {
            asked += "number $text"
            view = view.copy(numberWrong = false)
        }
    }

    private fun show() {
        val look = Sky.guess(World(0, hour = 13.0))
        rule.mainClock.autoAdvance = false
        rule.setContent { PhoneScreen(view, page, Around("phone"), look, hands, onPage = { page = it }, only = only, onOnly = { only = it }, settings = settings, sky = {}) }
        rule.mainClock.advanceTimeBy(2000)
    }

    private fun settle() {
        // What a test has changed is noticed by the screens only now.
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(1500)
    }

    @Test
    fun `a code typed on keys is sent when it is whole`() {
        show()
        rule.onNode(hasContentDescription("Type a code")).performClick()
        settle()
        val field = rule.onNode(hasSetTextAction())
        for (key in listOf(Key.K, Key.Seven, Key.Four, Key.M, Key.Nine, Key.X)) {
            field.performKeyInput { pressKey(key) }
            rule.mainClock.advanceTimeBy(60)
        }
        settle()
        assertEquals(listOf("code K74M9X"), asked)
    }

    @Test
    fun `half of the code of a display on this network is there already`() {
        view = view.copy(displays = listOf(Display("c", "Lobby", null, known = false, nearby = true, half = "7Q")))
        show()
        rule.onNode(hasText("Lobby")).performClick()
        settle()
        rule.onNode(hasText("Type the code on Lobby")).assertIsDisplayed()
        rule.onNode(hasSetTextAction()).performTextInput("4M9X")
        settle()
        assertEquals(listOf("code 7Q4M9X on c"), asked)
    }

    @Test
    fun `when the system refuses the sound without asking, there is a way to its settings`() {
        view = view.copy(scene = Scene.READY, display = Display("a", "Kitchen TV", DeviceKind.Tv, known = true, nearby = false, half = null), found = true)
        show()
        rule.onNode(hasText("Open the settings")).assertDoesNotExist()
        settings = PhoneSettings(soundBlocked = true)
        settle()
        rule.onNode(hasText(SOUND_BLOCKED)).assertIsDisplayed()
        rule.onNode(hasText("Open the settings")).performScrollTo().performClick()
        settle()
        assertEquals(listOf("settings of the system"), asked)
    }

    @Test
    fun `two digits are the number, and a wrong one can be typed again`() {
        view = view.copy(scene = Scene.NUMBER, display = Display("a", "Kitchen TV", DeviceKind.Tv, known = false, nearby = false, half = null), found = true, modes = listOf(CastMode.Url), askedUntil = 60_000)
        show()
        val field = rule.onNode(hasSetTextAction())
        field.performKeyInput { pressKey(Key.One) }
        rule.mainClock.advanceTimeBy(60)
        field.performKeyInput { pressKey(Key.Two) }
        settle()
        view = view.copy(numberWrong = true)
        settle()
        field.performTextInput("47")
        settle()
        assertEquals(listOf("number 12", "number 47"), asked)
    }
}
