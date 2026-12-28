package sh.contrail.shared

import android.content.Context
import android.os.SystemClock
import android.provider.Settings as SystemSettings
import java.io.File
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import sh.contrail.core.DeviceKind
import sh.contrail.engine.Log
import sh.contrail.engine.Loop
import sh.contrail.engine.ReceiverHost
import sh.contrail.engine.Settings
import sh.contrail.engine.SettingsStore
import sh.contrail.engine.Trust
import sh.contrail.engine.WeatherService
import sh.contrail.shared.media.Abilities
import sh.contrail.shared.media.ReceivingPlayer

/** This device as a display: its settings, its player and its receiver. There is one, for as long as the app lives. */
class Device private constructor(context: Context, kind: DeviceKind, app: String) {
    val settings = settings(context)
    private val loop = Loop("contrail", SystemClock::elapsedRealtime)
    private val client = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).build()
    private val abilities = Abilities(context)
    val player = ReceivingPlayer(context, client, abilities)

    /** For looking up the town that a display is in. */
    val towns = WeatherService(client)
    private val nearby = Nearby(context)
    val receiver = ReceiverHost(
        loop, vault(context), settings, player,
        // A server at home makes its own certificate. A film from anywhere has to have a proper one.
        Trust.apply(client.newBuilder()).build(),
        ReceiverHost.About(app, kind, abilities.capabilities),
        nearby,
    )
    private var watching: AutoCloseable? = null

    init {
        Log.info("this display decodes " + abilities.video.joinToString { "${it.codec} ${it.width}x${it.height} at ${it.fps}" })
    }

    /** Whose display this is now. */
    private var user: Any? = null

    /** The screens of [by] can be seen. From now on others can cast to this device. */
    fun start(by: Any) {
        user = by
        if (watching != null) return receiver.hurry()
        receiver.start()
        watching = nearby.watch(receiver::networkChanged)
    }

    /**
     * The screens of [by] cannot be seen any more. Whatever was cast now would play to nobody, so this device is gone
     * for everyone else. An activity may hear of that long after another one has taken its place, which then stays.
     */
    fun stop(by: Any) {
        if (user !== by) return
        user = null
        watching?.close()
        watching = null
        receiver.stop()
    }

    companion object {
        private var made: Device? = null
        private var store: SettingsStore? = null

        /** What its owner has chosen, which an app may want to know before this device is a display. */
        @Synchronized
        fun settings(context: Context): SettingsStore =
            store ?: SettingsStore(File(context.applicationContext.filesDir, "settings.json")) { Settings(name = name(context)) }.also { store = it }

        @Synchronized
        fun get(context: Context, kind: DeviceKind, app: String): Device =
            made ?: Device(context.applicationContext, kind, app).also { made = it }

        /** What its owner called this device, or else what its maker did. */
        private fun name(context: Context): String {
            val given = SystemSettings.Global.getString(context.contentResolver, SystemSettings.Global.DEVICE_NAME)
            return given?.takeIf(String::isNotBlank) ?: android.os.Build.MODEL
        }
    }
}
