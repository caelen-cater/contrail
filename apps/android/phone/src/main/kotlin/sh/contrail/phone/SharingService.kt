package sh.contrail.phone

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjectionManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.compose.ui.graphics.toArgb
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import sh.contrail.engine.Log
import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.Note
import sh.contrail.engine.sending.Reason
import sh.contrail.engine.sending.SendView
import sh.contrail.engine.sending.Source
import sh.contrail.phone.ui.notice
import sh.contrail.shared.design.Tokens
import sh.contrail.shared.media.sending.CameraFeed
import sh.contrail.shared.media.sending.ScreenFeed

/**
 * Keeps the app going while a display shows this screen, this camera or a file from here, and says so in a notification
 * that can stop it.
 *
 * Android wants things in this order for a screen: the person agrees, then this service is in the foreground as one that
 * films the screen, and only then may the projection be taken.
 */
class SharingService : Service() {
    private lateinit var phone: Phone
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** Making a feed takes a moment, and the screens must not wait for it. */
    private val maker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    /** The last thing that this service was started for. Another may be on its way. */
    private var latest = 0
    private var types = 0
    private var awake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        phone = Phone.get(this)
        val channel = NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        wifi = applicationContext.getSystemService(WifiManager::class.java).createWifiLock(keepingWifi(), "contrail:sharing").apply { acquire() }
        scope.launch {
            phone.desk.view.map { Shown(notice(it), runs(it), it.showing?.source ?: it.wish?.source) }.distinctUntilChanged().collect {
                if (types != 0) getSystemService(NotificationManager::class.java).notify(ID, notification(phone.desk.view.value))
            }
        }
        scope.launch { phone.desk.view.map { it.needed }.distinctUntilChanged().collect { endIfIdle() } }
    }

    /**
     * Ends the service once the display needs nothing of this device. It does that itself, and only when nothing else has
     * been started since: Android ends an app whose service is stopped before it could show its notification.
     */
    private fun endIfIdle() {
        if (types != 0 && phone.desk.view.value.needed == null) stopSelf(latest)
    }

    /**
     * Android honours the lock for low latency only while the app is in front, and a mirror is mostly of another app. The
     * one that works there does nothing any more from Android 14 on.
     */
    private fun keepingWifi() =
        if (Build.VERSION.SDK_INT >= 34) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else @Suppress("DEPRECATION") WifiManager.WIFI_MODE_FULL_HIGH_PERF

    private data class Shown(val text: String, val runs: Boolean?, val source: Source?)

    /** Whether it moves, and so can be paused. Nothing for a photo, and for something that is still on its way. */
    private fun runs(view: SendView): Boolean? {
        val showing = view.showing ?: return null
        return if (showing.source == Source.FILE) view.playing?.takeUnless { it.isPicture }?.isRunning else !showing.held
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latest = startId
        when (intent?.action) {
            SCREEN -> {
                foreground(if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0)
                stayAwake(screen = true)
                screen(intent)
            }
            CAMERA -> {
                foreground(if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0)
                stayAwake(screen = true)
                camera()
            }
            FILE -> {
                foreground(if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0)
                stayAwake(screen = false)
            }
            STOP -> phone.desk.stop()
            PAUSE -> phone.desk.paused(runs(phone.desk.view.value) != false)
            else -> stopSelf(startId)
        }
        // Somebody may have said no on the display while the system was still asking here. Then nobody wants this any more.
        phone.desk.afterwards { main.post(::endIfIdle) }
        return START_NOT_STICKY
    }

    /** A phone in a pocket would stop reading the file that a display is playing. A screen that is shared has to stay on: the system ends the sharing when it locks. */
    private fun stayAwake(screen: Boolean) {
        awake?.takeIf { it.isHeld }?.release()
        @Suppress("DEPRECATION") // The flag that took its place belongs to a window, and the person is in another app.
        val level = if (screen) PowerManager.SCREEN_DIM_WAKE_LOCK else PowerManager.PARTIAL_WAKE_LOCK
        awake = getSystemService(PowerManager::class.java).newWakeLock(level, "contrail:sharing").apply { acquire(LONGEST) }
    }

    private fun foreground(type: Int) {
        types = if (type == 0) -1 else type
        ServiceCompat.startForeground(this, ID, notification(phone.desk.view.value), type)
    }

    private fun screen(intent: Intent) {
        val agreed = IntentCompat.getParcelableExtra(intent, AGREED, Intent::class.java) ?: return phone.desk.failed(Failure(Reason.SCREEN_FAILED, "nobody has agreed"))
        val sound = intent.getBooleanExtra(SOUND, false)
        val projection = try {
            getSystemService(MediaProjectionManager::class.java).getMediaProjection(Activity.RESULT_OK, agreed)
        } catch (error: RuntimeException) {
            return phone.desk.failed(Failure(Reason.SCREEN_FAILED, error.toString()))
        } ?: return phone.desk.failed(Failure(Reason.SCREEN_FAILED, "there is no projection"))
        maker.execute {
            try {
                val feed = ScreenFeed(this, phone.media, projection, sound) { phone.desk.feedEnded(it, Note.ENDED_HERE) }
                phone.desk.chosen(Content.Live(Source.SCREEN, feed))
            } catch (error: RuntimeException) {
                Log.error("the screen cannot be filmed", error)
                projection.stop()
                phone.desk.failed(Failure(Reason.SCREEN_FAILED, error.toString()))
            }
        }
    }

    private fun camera() = maker.execute {
        try {
            val feed = CameraFeed(this, phone.media) { feed, _ -> phone.desk.feedEnded(feed, failure = Failure(Reason.CAMERA_FAILED, "it was taken away")) }
            phone.desk.chosen(Content.Live(Source.CAMERA, feed))
        } catch (error: Exception) {
            Log.error("the camera cannot be used", error)
            phone.desk.failed(Failure(Reason.CAMERA_FAILED, error.toString()))
        }
    }

    private fun notification(view: SendView): Notification {
        fun does(action: String) = PendingIntent.getService(this, 0, intent(this, action), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.icon_small)
            .setColor(Tokens.Colour.signalStrong.toArgb())
            .setContentTitle(notice(view))
            .setContentText(view.showing?.name)
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .apply {
                runs(view)?.let { addAction(0, getString(if (it) R.string.pause else R.string.go_on), does(PAUSE)) }
                addAction(0, getString(R.string.stop), does(STOP))
            }
            .build()
    }

    override fun onDestroy() {
        super.onDestroy()
        scope.cancel()
        maker.shutdown()
        awake?.takeIf { it.isHeld }?.release()
        wifi?.takeIf { it.isHeld }?.release()
    }

    companion object {
        private const val CHANNEL = "sharing"
        private const val ID = 1
        internal const val SCREEN = "sh.contrail.SCREEN"
        internal const val CAMERA = "sh.contrail.CAMERA"
        internal const val FILE = "sh.contrail.FILE"
        internal const val STOP = "sh.contrail.STOP"
        internal const val PAUSE = "sh.contrail.PAUSE"
        private const val AGREED = "agreed"
        private const val SOUND = "sound"

        /** Nobody films a screen for longer, and a lock that was forgotten must not empty the battery. */
        private const val LONGEST = 12 * 3_600_000L

        internal fun intent(context: Context, action: String) = Intent(context, SharingService::class.java).setAction(action)

        /** The person has agreed to have the screen filmed. [agreed] is what the system gave for that. */
        fun screen(context: Context, agreed: Intent, sound: Boolean) =
            ContextCompat.startForegroundService(context, intent(context, SCREEN).putExtra(AGREED, agreed).putExtra(SOUND, sound))

        fun camera(context: Context) = ContextCompat.startForegroundService(context, intent(context, CAMERA))

        /** A screen and a camera begin with this service. For a file it comes when the display does. */
        fun file(context: Context) = try {
            ContextCompat.startForegroundService(context, intent(context, FILE))
        } catch (error: IllegalStateException) {
            // The app has just gone to the back. The file plays for as long as the system lets it.
            Log.error("the app cannot stay awake for the file", error)
        }
    }
}
