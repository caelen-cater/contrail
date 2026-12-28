package sh.contrail.tv

import android.app.Application
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class RemoteTest {
    private val heard = mutableListOf<Remote.Key>()
    private val remote = Remote().apply { listener = { heard.add(it) } }

    /** A key that is held for so many repeats, as Android tells it. */
    private fun hold(code: Int, repeats: Int): List<Boolean> =
        (0..repeats).map { remote.key(KeyEvent(0, it * 50L, KeyEvent.ACTION_DOWN, code, it)) } + remote.key(KeyEvent(0, repeats * 50L, KeyEvent.ACTION_UP, code, 0))

    @Test
    fun `a key that is held is pressed once`() {
        for (code in listOf(KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP, KeyEvent.KEYCODE_MENU)) {
            heard.clear()
            assertTrue("the system must not take what is left of it", hold(code, 30).all { it })
            assertEquals(KeyEvent.keyCodeToString(code), 1, heard.size)
        }
    }

    @Test
    fun `an arrow that is held moves the film a few times a second`() {
        hold(KeyEvent.KEYCODE_DPAD_RIGHT, 20)
        assertEquals(List(5) { Remote.Key.FORWARD }, heard)
    }

    @Test
    fun `what opens while OK is held is not pressed by it`() {
        assertFalse(Remote.heldOk(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, 0)))
        assertTrue(Remote.heldOk(KeyEvent(0, 500, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, 1)))
        assertFalse("a list scrolls while an arrow is held", Remote.heldOk(KeyEvent(0, 500, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_DOWN, 1)))
    }

    @Test
    fun `keys for play and for pause are not the same`() {
        hold(KeyEvent.KEYCODE_MEDIA_PLAY, 0)
        hold(KeyEvent.KEYCODE_MEDIA_PAUSE, 0)
        assertEquals(listOf(Remote.Key.PLAY, Remote.Key.PAUSE), heard)
    }
}
