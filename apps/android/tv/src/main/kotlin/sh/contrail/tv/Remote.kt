package sh.contrail.tv

import android.view.KeyEvent

/** The keys of a remote that nothing with the focus has taken. */
class Remote {
    enum class Key { SELECT, MENU, PLAY_PAUSE, PLAY, PAUSE, BACKWARD, FORWARD, STOP, OTHER }

    var listener: ((Key) -> Boolean)? = null

    fun key(event: KeyEvent): Boolean {
        heard(event)
        val key = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_BUTTON_A -> Key.SELECT
            KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> Key.MENU
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE -> Key.PLAY_PAUSE
            KeyEvent.KEYCODE_MEDIA_PLAY -> Key.PLAY
            KeyEvent.KEYCODE_MEDIA_PAUSE -> Key.PAUSE
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_MEDIA_REWIND -> Key.BACKWARD
            KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> Key.FORWARD
            KeyEvent.KEYCODE_MEDIA_STOP -> Key.STOP
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> Key.OTHER
            else -> return false
        }
        // A key counts when it goes down. When it comes up again it still has to be taken, or the system uses it.
        if (event.action != KeyEvent.ACTION_DOWN) return key != Key.OTHER
        // While a key is held it goes down again twenty times a second. That moves a film, four times a second, and nothing else.
        val moves = key == Key.BACKWARD || key == Key.FORWARD
        if (event.repeatCount > 0 && (!moves || event.repeatCount % 5 != 0)) return true
        return listener?.invoke(key) ?: false
    }

    companion object {
        /**
         * Whether this is a key for OK that is still held. What opens under it gets the focus, and would take the rest of
         * the same press for one of its own: a question about someone new would be answered with "Allow".
         */
        fun heldOk(event: KeyEvent): Boolean = event.repeatCount > 0 && when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_BUTTON_A -> true
            else -> false
        }
    }
}
