package sh.contrail.phone

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.edit
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import sh.contrail.core.DeviceKind
import sh.contrail.engine.Loop
import sh.contrail.engine.Trust
import sh.contrail.engine.sending.Desk
import sh.contrail.engine.sending.Reading
import sh.contrail.engine.sending.ShelfServer
import sh.contrail.engine.sending.Source
import sh.contrail.shared.Device
import sh.contrail.shared.Displays
import sh.contrail.shared.Nearby
import sh.contrail.shared.logToSystem
import sh.contrail.shared.media.sending.SendingMedia
import sh.contrail.shared.vault

/** Everything of the app that lives longer than its screens. There is one, for as long as the process lives. */
class Phone private constructor(context: Context) {
    val kind = if (context.resources.configuration.smallestScreenWidthDp >= 600) DeviceKind.Tablet else DeviceKind.Phone
    val app = "contrail-android/${BuildConfig.VERSION_NAME}"
    val settings = Device.settings(context)
    val choices = Choices(context.getSharedPreferences("phone", Context.MODE_PRIVATE))
    val media = SendingMedia(context)
    private val displays = Displays(context)
    private val network = Nearby(context)
    private var watching: AutoCloseable? = null
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val desk = Desk(
        Loop("contrail-desk", SystemClock::elapsedRealtime), vault(context, "sending"),
        // A server at home makes its own certificate.
        Trust.apply(OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS)).build(),
        media, ShelfServer(),
    ) { settings.values.value.let { Desk.About(it.name, it.relay, kind, app) } }

    /** Nobody has looked at the app for a while. */
    private var resting = false

    init {
        logToSystem()
        desk.start()
        scope.launch { displays.all.collect { desk.nearby(it.values) } }
        scope.launch { settings.values.map { it.name to it.relay }.distinctUntilChanged().collect { desk.settingsChanged() } }
        scope.launch {
            desk.view.map { view -> view.displays.filter { it.known }.mapNotNull { display -> display.name?.let { display.id to it } }.takeIf { view.ready } }.distinctUntilChanged().collect { if (it != null) offer(context, it) }
        }
        scope.launch {
            desk.view.map { it.needed }.distinctUntilChanged().collect { needed ->
                if (needed == Source.FILE) SharingService.file(context)
                if (needed == null && resting) sleep()
            }
        }
    }

    /** The displays that were used last, for the share sheet and for whoever holds the icon of the app. */
    private fun offer(context: Context, known: List<Pair<String, String>>) {
        val icon = IconCompat.createWithResource(context, sh.contrail.shared.R.mipmap.icon)
        val offered = known.take(ShortcutManagerCompat.getMaxShortcutCountPerActivity(context).coerceAtMost(4)).mapIndexed { rank, (id, name) ->
            ShortcutInfoCompat.Builder(context, id)
                .setShortLabel(name).setIcon(icon).setRank(rank).setLongLived(true)
                .setCategories(setOf(DISPLAY))
                .setIntent(Intent(context, MainActivity::class.java).setAction(DISPLAY).putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, id))
                .build()
        }
        ShortcutManagerCompat.setDynamicShortcuts(context, offered)
    }

    /**
     * Shows a file that another app or the system has lent us. Reading it can take a while, and outlives the screen it
     * was picked on.
     */
    fun show(context: Context, uri: Uri) {
        val app = context.applicationContext
        val stop = CancellationSignal()
        val reading = Reading(stop::cancel)
        desk.show(reading)
        scope.launch(Dispatchers.IO) {
            Files.name(app, uri, stop)?.let { desk.named(reading, it) }
            Files.read(app, uri, stop)?.let { desk.read(reading, it) } ?: desk.unreadable(reading, "it cannot be read")
        }
    }

    /** The app is on the screen: look for displays, and get a lost connection back. */
    fun front() {
        main.removeCallbacks(rest)
        resting = false
        displays.start()
        if (watching == null) watching = network.watch(desk::networkChanged)
        desk.hurry()
    }

    /** Nobody looks at the app any more. Someone who comes back in a moment finds everything as it was. */
    fun back() {
        main.postDelayed(rest, 30_000)
    }

    private val rest = Runnable {
        displays.stop()
        resting = true
        if (desk.view.value.needed == null) sleep()
    }

    /** A cast that comes from here needs to know when the network changes, also behind another app. */
    private fun sleep() {
        watching?.close()
        watching = null
    }

    companion object {
        /** A display that is offered by name. It stands in `res/xml/shortcuts.xml` too. */
        const val DISPLAY = "sh.contrail.DISPLAY"
        private var made: Phone? = null

        /** Call it from the main thread. */
        fun get(context: Context): Phone = made ?: Phone(context.applicationContext).also { made = it }
    }
}

/** What a person has chosen on this phone, and what they have been asked. */
class Choices(private val kept: SharedPreferences) {
    private val sounds = MutableStateFlow(kept.getBoolean("sound", false))

    /** Whether the sound goes along with a shared screen. */
    val sound: StateFlow<Boolean> = sounds.asStateFlow()

    fun sound(on: Boolean) {
        sounds.value = on
        kept.edit { putBoolean("sound", on) }
    }

    /** The system is asked for the notification once, before the first screen is shared. */
    var askedToNotify: Boolean
        get() = kept.getBoolean("askedToNotify", false)
        set(value) = kept.edit { putBoolean("askedToNotify", value) }
}
