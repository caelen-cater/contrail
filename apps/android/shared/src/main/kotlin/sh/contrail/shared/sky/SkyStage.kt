package sh.contrail.shared.sky

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import androidx.compose.animation.core.Animatable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import sh.contrail.engine.Log
import sh.contrail.shared.Tidy
import sh.contrail.sky.Look
import sh.contrail.sky.World

/** A rectangle in front of the sky with round corners, in pixels from the top left. Where it is [glass], the sky behind it is frosted. The low sun keeps out from behind all of them. */
data class SkyPane(val x: Float, val y: Float, val width: Float, val height: Float, val radius: Float, val glass: Boolean)

/**
 * The sky behind a screen of the app. A finished picture is there at once, on every device. Where the device can draw it,
 * the living sky of `sky/` comes out from behind the picture after a while, and goes behind it again when it cannot be
 * kept up. All calls come from the main thread.
 *
 * [SkyView] shows it. [quiet] is a calm weather of the app's own, for screens that are not the home screen of a display.
 */
class SkyStage internal constructor(
    private val context: Context,
    private val quiet: Boolean,
    private val judge: Judge,
    private val open: (hear: (JSONObject) -> Unit, gone: (String, String) -> Unit) -> Window,
) {
    constructor(context: Context, quiet: Boolean = false) : this(context, quiet, Judge(context.applicationContext), { hear, gone -> SkyWindow(context, hear, gone) })

    private val scope: CoroutineScope = MainScope()
    private val pictures = Pictures(context.assets, if (quiet) Pictures.Pack.QUIET else Pictures.Pack.DISPLAY)

    private val seen = MutableStateFlow<Look?>(null)

    /** What the sky on the screen is like. Nothing while there is none. */
    val look: StateFlow<Look?> = seen.asStateFlow()

    private val shown = MutableStateFlow<Pictures.Picture?>(null)
    val picture: StateFlow<Pictures.Picture?> = shown.asStateFlow()

    private val alive = MutableStateFlow(false)

    /** Whether the living sky is what is seen, or is just coming out from behind the picture. */
    val living: StateFlow<Boolean> = alive.asStateFlow()

    /** How much of the picture is in front of the living sky, 0 to 1. */
    internal val cover = Animatable(1f)

    private val opened = MutableStateFlow<Window?>(null)
    internal val window: StateFlow<Window?> = opened.asStateFlow()

    /** What a test wants: `living` draws the sky with whatever there is, and `pictures` never tries. */
    var wish: String? = null

    private var world = World()
    private var width = 0
    private var height = 0
    private var panes = emptyList<SkyPane>()
    private var there = false
    private var front = false
    private var held = false
    private var painting: Job? = null
    private var trying: Job? = null
    private var letting: Job? = null

    /** Whether it was tried before, and how often it went wrong in a way that may pass. */
    private var tried = false
    private var losses = 0

    /** When it came out from behind the picture, on the clock of the system, or nought. */
    private var since = 0L

    /** What the page says about how it is doing. */
    private var card = ""
    private var notes = JSONObject()

    private val memory = object : ComponentCallbacks2 {
        override fun onConfigurationChanged(configuration: Configuration) {}

        @Deprecated("The system still calls it")
        override fun onLowMemory() = short()

        override fun onTrimMemory(level: Int) {
            @Suppress("DEPRECATION")
            if (level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) short()
        }

        private fun short() {
            if (opened.value != null) leave("memory", "the system has none left")
        }
    }

    init {
        context.applicationContext.registerComponentCallbacks(memory)
    }

    // ---------------------------------------------------------------- what the screens say

    fun world(next: World) {
        if (next == world) return
        world = next
        opened.value?.tell(JSONObject().put("do", "world").put("world", told()))
        if (there && front) paint()
    }

    internal fun size(width: Int, height: Int) {
        if (width == this.width && height == this.height) return
        this.width = width
        this.height = height
        // The page finds out by itself that it has another size.
        if (there && front) paint()
    }

    /** What stands in front of the sky. */
    fun panes(next: List<SkyPane>) {
        if (next == panes) return
        panes = next
        opened.value?.tell(JSONObject().put("do", "panes").put("width", width).put("panes", glass()))
    }

    /** The screen with the sky has come, or has gone: then nothing of it is kept but this. */
    internal fun show(on: Boolean) {
        there = on
        if (on) {
            if (front) paint()
        } else {
            painting?.cancel()
            drop()
            shown.value = null
            seen.value = null
        }
    }

    /** Whether the app is what is on the display. Of what it does not show it keeps one picture. */
    internal fun front(on: Boolean) {
        front = on
        if (on) {
            if (there) paint()
        } else {
            painting?.cancel()
            drop()
        }
    }

    /**
     * Leaves the sky as it is while something else lies over the app, such as a question of the system, or has the
     * device's whole attention, such as a screen that is being shared.
     */
    fun still(on: Boolean) {
        if (on == held) return
        held = on
        // A sky that is only being tried behind the picture begins again later.
        if (on && !alive.value) return drop()
        opened.value?.tell(JSONObject().put("do", "run").put("on", !on))
        letting?.cancel()
        // What stands still for long is as good as a picture, and takes a lot more memory.
        if (!on) attempt() else letting = scope.launch {
            delay(STILL)
            leave("rest", "it stands still")
        }
    }

    /** Somebody has pressed a key. While the sky is only being tried behind the picture it can keep the whole device busy, and then it begins again later. */
    fun touched() {
        if (opened.value != null && !alive.value && wish != "living") drop()
    }

    fun close() {
        there = false
        drop()
        scope.cancel()
        context.applicationContext.unregisterComponentCallbacks(memory)
    }

    // ---------------------------------------------------------------- the finished pictures

    /** Now, and on every minute, together with the digits of the clock. */
    private fun paint() {
        painting?.cancel()
        painting = scope.launch {
            while (isActive) {
                if (alive.value) seen.value = seen.value?.copy(sunHeight = world.at(System.currentTimeMillis()).height) else picture()
                val why = if (wish == null && opened.value != null) judge.notNow() else null
                if (why != null) leave("rest", why) else attempt()
                delay(60_000 - System.currentTimeMillis() % 60_000 + 25)
            }
        }
    }

    private suspend fun picture() {
        if (width == 0 || height == 0) return
        val moment = world.at(System.currentTimeMillis())
        val last = shown.value
        val (width, height) = width to height
        val from = System.nanoTime()
        val next = try {
            withContext(Dispatchers.Default) { pictures.paint(moment, width, height, last) }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            // The colours of the hour are behind the words then, and they wear the ink for those.
            Log.error("the finished pictures cannot be shown", error)
            seen.value = Look.guess(moment.height)
            return
        }
        if (next != null) {
            if (last == null) Log.info("the sky: a finished picture after ${(System.nanoTime() - from) / 1_000_000} ms")
            shown.value = next
        }
        if (!alive.value) seen.value = (next ?: last)?.look?.copy(sunHeight = moment.height)
    }

    /** What the sky will be like before there is a picture, for words that are there first. */
    fun guess(): Look = Look.guess(world.at(System.currentTimeMillis()).height)

    // ---------------------------------------------------------------- the living sky

    /** Opens the window when there is time for it and nothing speaks against it. */
    private fun attempt() {
        if (!there || !front || held || opened.value != null || trying?.isActive == true || wish == "pictures") return
        never?.let {
            // Another screen of the app has found that out before this one.
            if (last.isEmpty()) tell("finished pictures, because $it")
            return
        }
        trying = scope.launch {
            // The first seconds belong to whoever has just opened the app, and to the code on the display.
            delay(if (tried) AGAIN else ARRIVE)
            if (shown.value == null) return@launch
            if (wish != "living") {
                never = judge.never()
                val why = never ?: judge.notNow()
                if (why != null) return@launch tell("finished pictures, because $why")
            }
            tried = true
            begin()
            delay(HELLO)
            if (card.isEmpty()) return@launch leave("failed", "its page does not answer")
            delay(if (wish == "living") 10 * PATIENCE else PATIENCE)
            if (!alive.value) leave("slow", "nothing to see after ${PATIENCE / 1000} s")
        }
    }

    private fun begin() {
        val from = System.nanoTime()
        val window = try {
            open(::hear, ::leave).also { Log.info("the sky: a window for it after ${(System.nanoTime() - from) / 1_000_000} ms") }
        } catch (error: RuntimeException) {
            // A WebView that is being updated, or that somebody has taken out of the system.
            Log.error("there is no WebView", error)
            never = "there is no WebView"
            return
        }
        notes = JSONObject()
        card = ""
        window.tell(JSONObject().put("do", "run").put("on", !held).put("width", width))
        window.tell(JSONObject().put("do", "begin").put("world", told()).put("panes", glass()).put("forced", wish == "living"))
        opened.value = window
    }

    private fun hear(said: JSONObject) {
        when (said.getString("what")) {
            "here" -> {
                card = said.optString("card")
                val cost = said.optInt("cost")
                Log.info("the sky: $card${if (cost > 0) ", about $cost ms for a frame" else ""}")
            }
            "note" -> {
                notes = said
                // A sky of the plainest step has fewer pixels than the finished picture, and looks worse up close.
                if (alive.value && plain()) leave("plain", "this device only manages the plainest step")
            }
            "look" -> {
                val look = read(said.getJSONObject("look"))
                if (alive.value) seen.value = look else ahead = look
            }
            "shown" -> if (plain()) {
                leave("plain", "this device only manages the plainest step")
            } else {
                alive.value = true
                since = System.nanoTime()
                ahead?.let { seen.value = it }
                tell("living, step ${notes.optString("step")}, ${notes.optDouble("cost", 0.0)} ms of the graphics card a frame")
            }
            "gone" -> leave(said.getString("why"), said.optString("detail"))
        }
    }

    /** What the living sky looks like while the picture is still in front of it. */
    private var ahead: Look? = null

    private fun plain() = wish != "living" && notes.optString("step") == "least"

    /** The living sky has to go. The picture of this moment comes first, and then the window closes behind it. */
    private fun leave(why: String, detail: String) {
        if (opened.value == null) return
        tell("finished pictures again, $why${if (detail.isEmpty()) "" else ": $detail"}")
        // One that has kept up for a while was stopped by something else that keeps the card busy, and is tried again.
        val proven = since != 0L && System.nanoTime() - since > PROVEN
        when (why) {
            "software", "webgl", "halffloat", "failed" -> never = "it was tried: $why${if (detail.isEmpty()) "" else ", $detail"}"
            // In other weather it may manage more, the next time that the app is started.
            "plain" -> if (!proven) never = detail
            "slow" -> if (!proven) {
                never = "it was too slow"
                judge.tooSlow()
            }
            "lost", "memory" -> if (proven) losses = 1 else if (++losses >= LOSSES) never = "it was lost $LOSSES times"
        }
        if (!alive.value) return drop()
        alive.value = false
        scope.launch {
            shown.value = null
            picture()
        }
    }

    /** The picture is in front of everything again. */
    internal fun covered() {
        if (!alive.value && since != 0L) drop()
    }

    /** The living sky has come out from behind the picture, which nobody sees any more. */
    internal fun uncovered() {
        if (alive.value) shown.value = null
    }

    private fun drop() {
        trying?.cancel()
        trying = null
        letting?.cancel()
        val was = opened.value ?: return
        opened.value = null
        ahead = null
        since = 0
        alive.value = false
        was.close()
        Tidy.soon(context)
        if (there && front && shown.value == null) paint()
    }

    private fun tell(what: String) {
        if (what == last) return
        last = what
        Log.info("the sky: $what")
        story.value = what
    }

    private var last = ""
    private val story = MutableStateFlow("")

    /** What the sky is, and why, for whoever looks into it. */
    val said: StateFlow<String> = story.asStateFlow()

    // ---------------------------------------------------------------- in the words of the page

    /** The state of the display as the scene of the receiver for Linux knows it. */
    private fun told(): JSONObject {
        val (lat, lon) = world.place(System.currentTimeMillis())
        fun JSONObject.maybe(name: String, value: Any?) = apply { if (value != null) put(name, value) }
        val weather = if (quiet) QUIET else world.weather?.let {
            JSONObject().put("code", it.code).put("cloud", it.cloud).put("wind", JSONObject().put("speed", it.wind).put("from", it.windFrom)).put("unit", "C")
                .maybe("temp", it.celsius).maybe("at", it.at)
                .put("sky", JSONObject().maybe("low", it.low).maybe("mid", it.mid).maybe("high", it.high).maybe("sight", it.sight).maybe("depth", it.depth))
        }
        return JSONObject()
            .put("hour", world.hour ?: JSONObject.NULL)
            .put("place", JSONObject().put("lat", lat).put("lon", lon))
            .put("weather", weather ?: JSONObject.NULL)
            .put("view", if (quiet) "ground" else world.outlook.name.lowercase())
            .apply { if (wish == "living") put("motion", "full").put("quality", "least") }
    }

    private fun glass() = JSONArray().apply {
        for (pane in panes) {
            put(
                JSONObject().put("x", pane.x.toDouble()).put("y", pane.y.toDouble()).put("width", pane.width.toDouble()).put("height", pane.height.toDouble())
                    .put("radius", pane.radius.toDouble()).put("opacity", if (pane.glass) 1 else 0),
            )
        }
    }

    private fun read(look: JSONObject): Look {
        fun tone(name: String) = look.getJSONArray(name).let { Look.Tone(it.getDouble(0), it.getDouble(1), it.getDouble(2)) }
        val corners = look.getJSONObject("corners")
        fun place(name: String) = corners.getJSONObject(name).let { Look.Place(it.getDouble("min"), it.getDouble("max"), it.getDouble("mean")) }
        return Look(look.getDouble("light"), tone("ground"), tone("top"), place("name"), place("left"), place("right"), world.at(System.currentTimeMillis()).height)
    }

    internal companion object {
        /** Why there will be no living sky for as long as the app runs, on any of its screens. */
        private var never: String? = null

        /** For a test, which begins as the app does. */
        fun forget() {
            never = null
        }

        private const val ARRIVE = 4_000L

        /** After the screen has been away, a cast for example, somebody may well show the next thing at once. */
        private const val AGAIN = 20_000L

        /** How long the page may take until there is something to see. Making the shaders is most of it. */
        private const val PATIENCE = 90_000L

        /** And until it says anything at all. An old WebView that cannot read the page says nothing. */
        private const val HELLO = 25_000L
        private const val LOSSES = 3

        /** Below the minute after which the scene itself lets go of what it has. */
        private const val STILL = 45_000L
        private const val PROVEN = 600_000_000_000L

        /**
         * Some small clouds near the horizon and next to nothing over them, because words stand there. Nobody is asked for
         * it. The page that sends has the same (apps/web/src/ui/sky.ts), and so do its finished skies.
         */
        private val QUIET: JSONObject = JSONObject("""{"code":1,"cloud":20,"temp":16,"unit":"C","wind":{"speed":14,"from":240},"sky":{"low":16,"mid":0,"high":5}}""")
    }
}
