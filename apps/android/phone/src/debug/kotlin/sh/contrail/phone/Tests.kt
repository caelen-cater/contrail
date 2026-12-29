package sh.contrail.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import java.io.File
import kotlinx.coroutines.DelicateCoroutinesApi
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.launch
import sh.contrail.engine.Approval
import sh.contrail.engine.sending.Told
import sh.contrail.shared.Device
import sh.contrail.shared.sky.SkyStage
import sh.contrail.sky.World

// The doors that tests use. They are only in debug builds: the one that people get has none of this.

private var hour: Double? = null
private var wish: String? = null
private var telling = false

/** Takes settings from whoever starts the app, and tells the log what the screens show. */
@OptIn(DelicateCoroutinesApi::class)
internal fun prepareForTests(context: Context, intent: Intent) {
    val given = intent.extras
    given?.getString("hour")?.let { hour = it.toDouble() }
    given?.getString("sky")?.let { wish = it }
    val phone = Phone.get(context)
    phone.settings.change { old ->
        old.copy(
            name = given?.getString("name") ?: old.name,
            relay = given?.getString("server") ?: old.relay,
            approval = given?.getString("approval")?.let(Approval::valueOf) ?: old.approval,
        )
    }
    if (telling) return
    telling = true
    GlobalScope.launch {
        phone.desk.view.collect { Log.i("ContrailDesk", Told.json(it, System.currentTimeMillis() - SystemClock.elapsedRealtime())) }
    }
}

internal fun staged(world: World): World = hour?.let { world.copy(hour = it) } ?: world

/** What the test wants of the sky, and tells the log what it is. */
@OptIn(DelicateCoroutinesApi::class)
internal fun staged(sky: SkyStage): SkyStage {
    sky.wish = wish
    GlobalScope.launch { sky.said.collect { Log.i("ContrailSky", org.json.JSONObject().put("behind", it).toString()) } }
    return sky
}

/** This device as a display says what the television says, for the same tests. */
@OptIn(DelicateCoroutinesApi::class)
internal fun prepareDisplayForTests(device: Device) {
    GlobalScope.launch {
        device.receiver.view.collect { view ->
            Log.i(
                "ContrailState",
                org.json.JSONObject().put("phase", view.phase.name).put("url", view.pairing.url).put("code", view.pairing.code?.joinToString("")).put("site", view.pairing.site)
                    .put("problem", view.pairing.problem?.name).put("approval", view.approval?.name).put("number", view.approval?.number)
                    .put("title", view.cast?.title).put("by", view.cast?.by).put("paused", view.cast?.paused).put("notice", view.notice?.name).put("devices", 0).toString(),
            )
        }
    }
}

/** Does what a test says, in the words of [Told]: `adb shell am broadcast -n sh.contrail.app/sh.contrail.phone.Puppet --es say pause`. */
class Puppet : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val line = intent.getStringExtra("say") ?: return
        val done = Told.act(Phone.get(context).desk, line) { path -> Files.read(context, Uri.fromFile(File(path))) }
        if (!done) Log.w("ContrailDesk", "not a command: $line")
        // Whoever said it wants to know that it has arrived.
        intent.getStringExtra("number")?.let { Log.i("ContrailDesk", "{\"did\":$it}") }
    }
}
