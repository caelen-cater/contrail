package sh.contrail.phone.ui

import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.roundToInt
import sh.contrail.core.CastMode
import sh.contrail.core.HiddenReason
import sh.contrail.core.PlaybackState
import sh.contrail.engine.sending.Display
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.Note
import sh.contrail.engine.sending.Playing
import sh.contrail.engine.sending.Reason
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.SendView
import sh.contrail.engine.sending.Source

/** What a button under a message can do. */
enum class Remedy { RETRY, AGAIN, OTHER, HOME, SCAN, CODE, ADDRESS, FILE, START_OVER, APP_SETTINGS }

data class Message(val title: String, val body: String, val remedies: List<Pair<Remedy, String>>)

/** What displays call it, and what people do. `phone` or `tablet`. */
data class Around(val device: String, val now: LocalTime = LocalTime.now(), val locale: Locale = Locale.getDefault())

private val SCAN = Remedy.SCAN to "Scan the code"
private val SCAN_NEW = Remedy.SCAN to "Scan the new code"
private val TYPE_CODE = Remedy.CODE to "Type the code"
private val TYPE_NEW = Remedy.CODE to "Type the new code"
private val RETRY = Remedy.RETRY to "Try again"
private val AGAIN = Remedy.AGAIN to "Try again"
private val OTHER = Remedy.OTHER to "Show something else"
private val PLAY_LINK = Remedy.ADDRESS to "Play a link instead"

/** About the code: nobody wants it over a film all the time. */
private const val CALLED_UP = "While something is on, a key on the remote brings it up."

/** What went wrong and what to do next. Every reason has its own words, and they are those of the web sender. */
fun explain(failure: Failure, view: SendView, around: Around): Message {
    val tv = view.display.called("the display")
    val tvFirst = view.display.called("The display")
    val site = failure.site ?: view.site
    val device = around.device
    return when (failure.reason) {
        Reason.BAD_LINK -> Message("This link is not complete", "Part of it is missing. Scan the QR code on the display again, or type the code under it.", listOf(SCAN, TYPE_CODE))
        Reason.LINK_CHANGED -> Message("The code on $tv has changed", "It changes after each use, and every hour. Scan the new one, or type it.", listOf(SCAN_NEW, TYPE_NEW))
        Reason.BAD_CODE -> Message("That code did not work", "Look at the display again. The code may have changed since you read it.", listOf(TYPE_CODE, SCAN))
        Reason.CODE_UNKNOWN -> Message("$site does not know this code", "Look at the code again, and check that the display says $site next to it.", listOf(TYPE_CODE))
        Reason.TOO_MANY_CODES -> Message(
            "Too many wrong codes",
            "$tvFirst takes typed codes again ${failure.retryAfter?.let { comeBack(it, around) } ?: "in about 15 minutes"}. Scanning its QR code still works.",
            listOf(SCAN),
        )
        Reason.OFFLINE -> Message("$tvFirst is not online", "Check that it is switched on and has a network connection.", listOf(RETRY))
        Reason.NO_CONNECTION -> Message("No connection to $site", "Check your internet connection. Some work and guest networks block sites like this one.", listOf(RETRY))
        Reason.ELSEWHERE -> Message("$tvFirst is not on this network", "It only talks to devices on its own network. Join the same Wi-Fi, then try again.", listOf(RETRY))
        Reason.RELAY_BUSY -> Message("$site is busy", "Too many people on your network are connecting at once. Try again ${comeBack(failure.retryAfter ?: 30, around)}.", listOf(RETRY))
        Reason.TIMEOUT -> Message("$tvFirst did not answer", "It may be starting up or have a slow connection. Give it a moment.", listOf(RETRY))
        Reason.FORGOTTEN -> Message("$tvFirst does not know this $device", "It was removed there, or the display was reset. Scan its code to get back in.", listOf(SCAN, TYPE_CODE))
        Reason.WRONG_DEVICE -> Message(
            "This is not the display you used before",
            "Something else answers in place of $tv, so nothing was shared. If the display was reset, start over with its new code.",
            listOf(Remedy.START_OVER to "Start over"),
        )
        Reason.CROWDED -> Message("Too many people are using $tv", "Someone has to leave before you can join. Try again in a minute.", listOf(RETRY))
        Reason.OUT_OF_DATE -> Message("This app and $tv do not match", "One of them is out of date. Update both, then try again.", listOf(RETRY))

        Reason.DECLINED -> Message("Someone said no on $tv", "If that was a mistake, scan the new QR code. $CALLED_UP", listOf(SCAN_NEW, TYPE_NEW))
        Reason.NO_ANSWER -> Message("Nobody answered on $tv", "The question goes away after a minute. Go to the display first, then scan the new QR code. $CALLED_UP", listOf(SCAN_NEW, TYPE_NEW))
        Reason.NOT_ALLOWED -> Message("$tvFirst does not take new visitors", "Ask whoever looks after it to let this $device in.", listOf(Remedy.HOME to "Use another display"))
        Reason.TOO_MANY_NUMBERS -> Message("Three wrong numbers", "Scan or type the new code to try again. $CALLED_UP", listOf(SCAN_NEW, TYPE_NEW))
        Reason.CODE_REPLACED -> Message("The code on $tv has changed", "Someone else was turned down, and then the code changes for everybody who was waiting.", listOf(SCAN_NEW, TYPE_NEW))
        Reason.VISIT_OVER -> Message("Your visit to $tv is over", "It forgets visitors ten minutes after they last showed something. Scan its code to go on.", listOf(SCAN, TYPE_CODE))
        Reason.SWITCHED_OFF -> Message("$tvFirst was switched off", "Switch it on, then try again.", listOf(RETRY))

        Reason.NOT_SUPPORTED -> when (failure.mode) {
            is CastMode.Url -> Message("$tvFirst cannot play links", "It can show something else from here.", listOf(OTHER))
            is CastMode.File -> Message("$tvFirst cannot play files from here", "A link to a video or picture may work.", listOf(PLAY_LINK))
            else -> Message("$tvFirst cannot show a live picture", "It can play videos and pictures.", listOf(OTHER))
        }
        Reason.NOTHING_ON -> Message("Nothing is on $tv any more", "It ended just before you pressed.", listOf(OTHER))
        Reason.LOAD_FAILED -> if (view.last == Source.LINK) {
            Message(
                "$tvFirst could not open that",
                "The address may be wrong, or only work where you are signed in. Use one that leads straight to a video, a picture or music.",
                listOf(Remedy.ADDRESS to "Try another link", OTHER),
            )
        } else {
            Message("$tvFirst could not open that", "The file may be damaged, or be of a kind that it does not know.", listOf(AGAIN, OTHER))
        }
        Reason.FORMAT -> Message("$tvFirst cannot play this format", "MP4 videos, MP3 music and JPEG or PNG pictures nearly always work.", listOf(OTHER))
        Reason.PROTECTED -> Message("This video is protected", "Its makers do not let it leave their own apps, so it cannot be shown this way. Try their app on the TV itself.", listOf(OTHER))
        Reason.FILE_GONE -> Message("The file could not be read any more", "It may have been moved, renamed or deleted.", listOf(Remedy.FILE to "Choose a file"))
        Reason.NO_PATH -> Message(
            "This network keeps you and $tv apart",
            "Guest and office networks often do. Put both on the same home Wi-Fi. Links play even so, because the display opens them itself.",
            listOf(AGAIN, PLAY_LINK),
        )
        Reason.CONNECTION_LOST -> Message("The connection to $tv broke", "Nothing is being shared now. If it happens often, move closer to the Wi-Fi.", listOf(Remedy.AGAIN to "Share again"))

        Reason.SCREEN_FAILED -> Message("The screen could not be shared", "Try once more. If it does not help, restart this $device.", listOf(AGAIN, OTHER))
        Reason.CAMERA_BLOCKED -> Message("Contrail may not use the camera", "Allow it in the settings of this $device, then try again.", listOf(Remedy.APP_SETTINGS to "Open the settings", OTHER))
        Reason.CAMERA_FAILED -> Message("The camera is not free", "Another app may be using it. Close that app, then try again.", listOf(AGAIN, OTHER))
        Reason.NO_ENCODER -> Message("This $device cannot make the video", "It has nothing to turn its screen into H.264. Photos, videos and links work without it.", listOf(OTHER))
        Reason.UNEXPECTED -> Message("Something went wrong with $tv", "Try again. If it keeps happening, switch the display off and on.", listOf(RETRY))
    }
}

/** A short name is not split over two lines. */
private fun Display?.called(otherwise: String): String = this?.name?.let { if (it.length <= 18) it.replace(' ', '\u00a0') else it } ?: otherwise

/** What is wrong with a typed code, on the line under it. */
fun codeProblem(failure: Failure, view: SendView, around: Around): String = explain(failure, view, around).let { "${it.title}. ${it.body}" }

/** What is on its way, where a sentence starts with it. */
private fun yours(source: Source) = when (source) {
    Source.SCREEN -> "Your screen"
    Source.CAMERA -> "Your camera"
    Source.FILE -> "Your file"
    Source.LINK -> "Your link"
}

/** The heading of a card and the sentence under it. */
fun heading(view: SendView, around: Around): Pair<String, String> {
    val tv = view.display.called("the display")
    val wish = view.wish
    return when (view.scene) {
        Scene.HOME -> when {
            wish != null -> "Where should ${wish.name?.let { "“${short(it)}”" } ?: yours(wish.source).lowercase()} go?" to ""
            view.displays.isEmpty() -> "Share to a display" to "Scan its QR code, or type the code under it."
            view.displays.any { it.known } -> "Your displays" to ""
            else -> "On this network" to ""
        }
        Scene.SEVERAL -> "Which one is it?" to "More than one display shows a code like that."
        Scene.READY -> "Share to ${view.display.called("this display")}" to if (view.found) "Nothing is shown until you choose something." else "Connecting."
        Scene.CHOOSING -> if (wish?.source == Source.CAMERA) "Allow the camera" to "Your ${around.device} is asking." else "Choose what to share" to "Your ${around.device} is asking."
        Scene.QUEUE -> "Waiting for $tv" to "It asks about one person at a time. Yours comes up by itself."
        Scene.APPROVE -> "Say yes on $tv" to "It is asking about ${view.me}. Use its remote or touch its screen."
        Scene.NUMBER -> "Type the number on $tv" to "It shows two digits for ${view.me}."
        Scene.REPLACE -> "${view.replace.orEmpty().ifBlank { "Someone" }} is showing something on $tv" to "Yours can replace it."
        Scene.SENDING -> if (wish?.source == Source.FILE && !wish.chosen) "Getting ${wish.name?.let { "“${short(it)}”" } ?: "your file"} ready" to "It takes a little longer when it is not on this ${around.device} yet."
        else (if (view.found) "Putting it on $tv" else "Finding $tv") to "This takes a moment."
        Scene.MIRROR -> mirrorHeading(view, tv, around)
        Scene.REMOTE -> remoteHeading(view, tv, around)
        Scene.TROUBLE -> "" to ""
    }
}

/** Nobody knows what is on a display that cannot be asked. */
private fun dropped(view: SendView): Pair<String, String> =
    if (view.switchedOff) "${view.display.called("The display")} was switched off" to "This goes on when it is back."
    else "The connection to ${view.display.called("the display")} dropped" to "Getting it back. This takes a moment."

private fun mirrorHeading(view: SendView, tv: String, around: Around): Pair<String, String> {
    val showing = view.showing
    return when {
        !view.connected -> dropped(view)
        showing?.held == true -> "Paused on $tv" to "It keeps the last picture. Nobody sees what you do now."
        showing?.source == Source.CAMERA -> "Your camera is on $tv" to ""
        else -> "Your screen is on $tv" to "Go to any other app. It stays there until you stop it, or lock this ${around.device}."
    }
}

private fun remoteHeading(view: SendView, tv: String, around: Around): Pair<String, String> {
    val playing = view.playing
    if (!view.connected) return dropped(view)
    if (playing?.ours != true) {
        return "${playing?.owner ?: "Someone"} is showing something on $tv" to if (playing?.mode is CastMode.Mirror) "" else "You can control it from here too."
    }
    val title = when (playing.state) {
        PlaybackState.PLAYING -> if (playing.isPicture) "Showing on $tv" else "Playing on $tv"
        PlaybackState.PAUSED -> "Paused on $tv"
        PlaybackState.ENDED -> "Finished on $tv"
        PlaybackState.ERROR -> "Stopped on $tv"
        else -> "Loading on $tv"
    }
    // A link goes on by itself, which nobody has to know who does not wonder.
    return title to if (view.showing?.needsUs == true) "It comes from here, so this ${around.device} has to stay on." else ""
}

/** What covers the cast, when something does, or else what has just happened. */
fun line(view: SendView, around: Around): String? {
    val tv = view.display?.name ?: "The display"
    return when {
        view.scene == Scene.TROUBLE || view.scene == Scene.HOME -> null
        // While the connection is down the heading of what is on says that it is.
        !view.connected -> when {
            view.scene == Scene.MIRROR || view.scene == Scene.REMOTE -> null
            view.switchedOff -> "$tv was switched off. This goes on when it is back."
            else -> "The connection to $tv dropped. Getting it back."
        }
        view.playing?.hidden is HiddenReason.DisplayOff -> "$tv seems to be switched off."
        view.playing?.hidden != null -> "$tv is showing something else for a moment. This comes back by itself."
        else -> when (view.note) {
            null -> null
            Note.REPLACED -> "Something else took the place of what you were showing."
            Note.STOPPED -> "Someone else stopped it."
            Note.STOPPED_THERE -> "Someone stopped it on ${view.display?.name ?: "the display"}."
            Note.TIMED_OUT -> "$tv stopped it after an hour without a change."
            Note.ENDED_HERE -> "Your ${around.device} stopped sharing. It does that when it is locked."
            Note.NOT_POSSIBLE -> "$tv cannot do that with what is on now."
            Note.NO_REACTION -> "$tv did not react. Try again."
        }
    }
}

/** What the notification says while something of this device is on a display. */
fun notice(view: SendView): String {
    val tv = view.display?.name ?: "the display"
    val showing = view.showing
    return when (showing?.source ?: view.wish?.source) {
        Source.SCREEN -> if (showing == null) "Putting your screen on $tv" else if (showing.held) "Paused on $tv" else "Your screen is on $tv"
        Source.CAMERA -> if (showing == null) "Putting your camera on $tv" else "Your camera is on $tv"
        Source.FILE -> if (showing == null) "Putting your file on $tv" else if (view.playing?.isPicture == true) "Showing on $tv" else "Playing on $tv"
        // What was here is over, and the notification goes in a moment.
        Source.LINK, null -> "Nothing of yours is on $tv"
    }
}

/** `83000` is `1:23`. Hours appear when [of], the longest time next to it, has them. */
fun clock(milliseconds: Long, of: Long = milliseconds): String {
    val seconds = milliseconds / 1000
    fun two(n: Long) = n.toString().padStart(2, '0')
    return if (of >= 3_600_000) "${seconds / 3600}:${two(seconds / 60 % 60)}:${two(seconds % 60)}" else "${seconds / 60}:${two(seconds % 60)}"
}

/** The same for someone who listens: `1 minute 23 seconds`. */
fun spokenTime(milliseconds: Long): String {
    val seconds = milliseconds / 1000
    val parts = listOf(seconds / 3600 to "hour", seconds / 60 % 60 to "minute", seconds % 60 to "second").filter { it.first > 0 }
    return parts.joinToString(" ") { (n, one) -> count(n, one) }.ifEmpty { "0 seconds" }
}

private fun count(n: Long, one: String) = "$n $one${if (n == 1L) "" else "s"}"

/** When to come back: `in 14 minutes, at about 16:20`. */
internal fun comeBack(seconds: Long, around: Around): String {
    if (seconds < 60) return "in ${count(seconds.coerceAtLeast(1), "second")}"
    val minutes = ceil(seconds / 60.0).toLong()
    val wait = if (minutes < 100) count(minutes, "minute") else count((minutes / 60.0).roundToInt().toLong(), "hour")
    val at = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(around.locale).format(around.now.plusSeconds(seconds))
    return "in $wait, at about $at"
}

/** A name that leaves room for the rest of the sentence. */
private fun short(name: String) = if (name.length <= 28) name else "${name.take(16).trim()}…${name.takeLast(9).trim()}"
