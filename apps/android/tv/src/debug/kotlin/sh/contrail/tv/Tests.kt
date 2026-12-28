package sh.contrail.tv

import android.content.Intent
import android.util.Log
import androidx.compose.runtime.Composable
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import org.json.JSONObject
import sh.contrail.engine.Approval
import sh.contrail.engine.CardShape
import sh.contrail.engine.Place
import sh.contrail.engine.WeatherDetail
import sh.contrail.shared.Device
import sh.contrail.sky.World

// The doors that tests use. They are only in debug builds: the one that people get has none of this.

private var hour: Double? = null
private var weather: World.Report? = null
private var telling = false

/** Takes settings from whoever starts the app, and tells the log what is on the display, the link included. */
@OptIn(kotlinx.coroutines.DelicateCoroutinesApi::class)
internal fun prepareForTests(intent: Intent, device: Device) {
    val given = intent.extras
    if (given != null && !given.isEmpty) {
        hour = given.getString("hour")?.toDouble()
        weather = given.getString("weather")?.split(',')?.map(String::toDouble)?.let { World.Report(it[0].toInt(), it[1].toInt(), it[2], it[3]) }
        device.settings.change { old ->
            old.copy(
                name = given.getString("name") ?: old.name,
                relay = given.getString("server") ?: old.relay,
                approval = given.getString("approval")?.let(Approval::valueOf) ?: old.approval,
                card = given.getString("card")?.let(CardShape::valueOf) ?: old.card,
                weather = given.getString("detail")?.let(WeatherDetail::valueOf) ?: old.weather,
                showDate = given.getString("date")?.toBoolean() ?: old.showDate,
                place = given.getString("place")?.split(',')?.let { Place.of(it[0], it[1].toDouble(), it[2].toDouble(), it.getOrNull(3)) } ?: old.place,
            )
        }
    }
    if (telling) return
    telling = true
    GlobalScope.launch {
        device.receiver.view.combine(device.receiver.devices) { view, devices ->
            JSONObject()
                .put("phase", view.phase.name).put("url", view.pairing.url).put("code", view.pairing.code?.joinToString("")).put("site", view.pairing.site)
                .put("problem", view.pairing.problem?.name).put("approval", view.approval?.name).put("number", view.approval?.number)
                .put("title", view.cast?.title).put("by", view.cast?.by).put("paused", view.cast?.paused).put("sound", view.cast?.soundOnly)
                .put("notice", view.notice?.name).put("devices", devices.size).toString()
        }.distinctUntilChanged().collect { Log.i("ContrailState", it) }
    }
}

/** A sky for a picture, at an hour and in a weather of the test's choice. */
@Composable
internal fun forTests(world: World): World = world.copy(hour = hour, weather = weather ?: world.weather)
