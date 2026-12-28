package sh.contrail.tv

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import sh.contrail.core.DeviceKind
import sh.contrail.shared.Device
import sh.contrail.shared.logToSystem

/** The whole app: a display that waits, and shows what is cast to it. */
class MainActivity : ComponentActivity() {
    private lateinit var device: Device
    private val remote = Remote()
    private val main = Handler(Looper.getMainLooper())
    private val leave = Runnable { device.stop() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        logToSystem()
        device = Device.get(this, DeviceKind.Tv, "contrail-tv/${BuildConfig.VERSION_NAME}")
        prepareForTests(applicationContext, intent, device)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        setContent { Television(device, remote, onAwake = ::stayAwake, onLeave = ::finish) }
    }

    override fun onStart() {
        super.onStart()
        main.removeCallbacks(leave)
        device.start()
    }

    /** Nobody sees the display any more, so nothing is played to it. Whoever comes back at once finds everything as it was. */
    override fun onStop() {
        super.onStop()
        device.receiver.endCast()
        main.postDelayed(leave, PATIENCE)
    }

    override fun onDestroy() {
        super.onDestroy()
        main.removeCallbacks(leave)
        device.stop()
        device.sky.close()
    }

    /** The display stays on while the home screen or a cast is there, and may go to sleep over the settings. */
    private fun stayAwake(on: Boolean) =
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    /** That a remote is attached does not mean that its keys arrive. Now one has. */
    override fun onUserInteraction() {
        super.onUserInteraction()
        device.receiver.input()
    }

    // What nothing with the focus has taken ends up here.

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean = remote.key(event) || super.onKeyDown(keyCode, event)

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean = remote.key(event) || super.onKeyUp(keyCode, event)

    private companion object {
        const val PATIENCE = 60_000L
    }
}
