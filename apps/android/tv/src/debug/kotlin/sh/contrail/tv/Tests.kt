package sh.contrail.tv

import android.content.Context
import android.content.Intent
import android.util.Log
import android.view.KeyEvent
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.launch
import org.json.JSONObject
import sh.contrail.engine.Approval
import sh.contrail.engine.CardShape
import sh.contrail.engine.Outlook
import sh.contrail.engine.Place
import sh.contrail.engine.Weather
import sh.contrail.engine.WeatherDetail
import sh.contrail.shared.Device
import sh.contrail.shared.Displays
import sh.contrail.shared.sky.SkyStage

// The doors that tests use. They are only in debug builds: the one that people get has none of this.

private var staged: Staged? = null
private var telling = false
private val stage = MutableStateFlow<SkyStage?>(null)

/** Takes settings from whoever starts the app, and tells the log what is on the display, the link included. */
@OptIn(kotlinx.coroutines.DelicateCoroutinesApi::class, kotlinx.coroutines.ExperimentalCoroutinesApi::class)
internal fun prepareForTests(context: Context, intent: Intent, device: Device, sky: SkyStage) {
    stage.value = sky
    val given = intent.extras
    if (given != null && !given.isEmpty) {
        sky.wish = given.getString("sky")
        val hour = given.getString("hour")?.toDouble()
        staged = Staged(
            hour,
            hour?.let { LocalDate.of(2026, 12, 25).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() + (it * 3_600_000).toLong() },
            given.getString("weather")?.split(',')?.map(String::toDouble)?.let {
                Weather(it[0].toInt(), hour == null || hour in 6.1..18.9, it[4], false, it[4] + 3, it[4] - 6, it[1].toInt(), it[2], it[3].toInt())
            },
        )
        device.settings.change { old ->
            old.copy(
                name = given.getString("name") ?: old.name,
                relay = given.getString("server") ?: old.relay,
                approval = given.getString("approval")?.let(Approval::valueOf) ?: old.approval,
                card = given.getString("card")?.let(CardShape::valueOf) ?: old.card,
                weather = given.getString("detail")?.let(WeatherDetail::valueOf) ?: old.weather,
                view = given.getString("view")?.let(Outlook::valueOf) ?: old.view,
                showDate = given.getString("date")?.toBoolean() ?: old.showDate,
                place = given.getString("place")?.split(',')?.let { Place.of(it[0], it[1].toDouble(), it[2].toDouble(), it.getOrNull(3)) } ?: old.place,
            )
        }
    }
    if (given?.getString("find") == "true") {
        // Whether this display hears itself on the network says that both halves work.
        val displays = Displays(context)
        displays.start()
        GlobalScope.launch { displays.all.collect { all -> Log.i("ContrailState", JSONObject().put("nearby", all.values.joinToString { "${it.name} at ${it.addresses}" }).toString()) } }
    }
    if (telling) return
    telling = true
    GlobalScope.launch {
        val sky = stage.filterNotNull().flatMapLatest { sky -> combine(sky.look, sky.living, sky.said) { look, living, said -> Triple(look != null, living, said) } }
        combine(device.receiver.view, device.receiver.devices, device.settings.values, sky) { view, devices, settings, (there, living, said) ->
            JSONObject()
                .put("phase", view.phase.name).put("url", view.pairing.url).put("code", view.pairing.code?.joinToString("")).put("site", view.pairing.site)
                .put("problem", view.pairing.problem?.name).put("approval", view.approval?.name).put("number", view.approval?.number)
                .put("title", view.cast?.title).put("by", view.cast?.by).put("paused", view.cast?.paused).put("sound", view.cast?.soundOnly).put("position", view.cast?.let { it.position / 5000 * 5 })
                .put("notice", view.notice?.name).put("devices", devices.size).put("volume", settings.volume).put("sky", there).put("living", living).put("why", said).toString()
        }.distinctUntilChanged().collect { Log.i("ContrailState", it) }
    }
}

/** What the test wants to see, if there is one. */
internal fun forTests(): Staged? = staged

/** Writes down the keys that arrive, which tells a slow remote from one that is held. */
internal fun heard(event: KeyEvent) {
    Log.d("ContrailKeys", "${KeyEvent.keyCodeToString(event.keyCode)} ${if (event.action == KeyEvent.ACTION_DOWN) "down" else "up"} ${event.repeatCount}")
}
