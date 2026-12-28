package sh.contrail.engine

import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import sh.contrail.core.Advertisement
import sh.contrail.core.Capabilities
import sh.contrail.core.CastMode
import sh.contrail.core.DeviceKind
import sh.contrail.core.VideoCapability
import sh.contrail.core.newIdentity

/** A whole receiver on this computer, without a display. */
class Bench(folder: File, relay: String, private val addresses: List<String> = listOf("127.0.0.1")) {
    val loop = Loop("receiver") { System.nanoTime() / 1_000_000 }
    val settings = SettingsStore(File(folder, "settings.json")) { Settings(name = "Bench", relay = relay) }
    val player = PretendPlayer()
    val announced = mutableListOf<Advertisement>()
    private val store = File(folder, "devices")
    private val vault = object : Vault {
        override val identity: ByteArray = File(folder, "identity").let { file ->
            if (file.exists()) file.readBytes() else newIdentity().also(file::writeBytes)
        }

        override fun receiverState() = store.takeIf(File::exists)?.readBytes()

        override fun saveReceiverState(state: ByteArray) = store.writeBytes(state)
    }
    val host = ReceiverHost(
        loop, vault, settings, player,
        Trust.apply(OkHttpClient.Builder().connectTimeout(5, TimeUnit.SECONDS)).build(),
        ReceiverHost.About(
            "contrail-tv/test", DeviceKind.Tv,
            Capabilities(
                modes = listOf(CastMode.Url, CastMode.Mirror, CastMode.File), video = listOf(VideoCapability("h264", 1920, 1080, 60)),
                audio = listOf("opus"), mime = listOf("video/mp4", "image/jpeg"), volume = true,
            ),
        ),
        object : ReceiverHost.Network {
            override fun addresses() = addresses
            override fun announce(advertisement: Advertisement, port: Int) {
                synchronized(announced) { announced += advertisement }
            }

            override fun hide() {}
        },
    )

    /** Says goodbye, and waits until everything is stored. */
    fun close() {
        host.stop()
        loop.ask {}
    }

    /** Waits until the screens would show something that fits. */
    fun until(what: String, fits: (View) -> Boolean): View = runBlocking {
        try {
            withTimeout(15_000) { host.view.first(fits) }
        } catch (error: Exception) {
            throw AssertionError("no view with $what. The last one: ${host.view.value}", error)
        }
    }
}
