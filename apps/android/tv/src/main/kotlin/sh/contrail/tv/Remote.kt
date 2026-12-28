package sh.contrail.tv

import android.view.KeyEvent

/** The keys of a remote that nothing with the focus has taken. */
class Remote {
    enum class Key { SELECT, MENU, PLAY_PAUSE, PLAY, PAUSE, BACKWARD, FORWARD, STOP, OTHER }

    var listener: ((Key) -> Boolean)? = null

    fun key(event: KeyEvent): Boolean {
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
        return if (event.action == KeyEvent.ACTION_DOWN) listener?.invoke(key) ?: false else key != Key.OTHER
    }
}
