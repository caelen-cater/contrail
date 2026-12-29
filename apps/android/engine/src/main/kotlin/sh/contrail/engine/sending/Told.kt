package sh.contrail.engine.sending

import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import sh.contrail.core.CastMode

/**
 * The desk for programs: what it shows as a line of JSON, and what a person does as a line of words. They are those of
 * the desktop app's sender (`apps/desktop/crates/sender/examples/send.rs`), so that one set of tests fits both.
 * Builds for people do not use it.
 */
object Told {
    /** [epoch] is what the clock of the desk has to be moved by to be the time of day. */
    fun json(view: SendView, epoch: Long): String = buildJsonObject {
        put("scene", view.scene.name.lowercase())
        put("site", view.site)
        put("me", view.me)
        putJsonArray("displays") { view.displays.forEach { add(buildJsonObject { display(it) }) } }
        putJsonArray("several") { view.several.forEach { add(buildJsonObject { display(it) }) } }
        put("codeLength", view.codeLength)
        put("checkingCode", view.checkingCode)
        put("codeFailure", view.codeFailure?.let(::failure) ?: JsonNull)
        put("display", view.display?.let { buildJsonObject { display(it) } } ?: JsonNull)
        put("code", view.code?.joinToString(" "))
        put("found", view.found)
        put("askedUntil", view.askedUntil?.plus(epoch))
        put("checkingNumber", view.checkingNumber)
        put("numberWrong", view.numberWrong)
        putJsonArray("modes") { view.modes.orEmpty().forEach { add(mode(it)) } }
        put("playing", view.playing?.let { playing ->
            buildJsonObject {
                put("state", playing.state.name.lowercase())
                put("mode", playing.mode?.let(::mode))
                put("ours", playing.ours)
                put("owner", playing.owner)
                put("title", playing.title)
                put("mime", playing.mime)
                put("duration", playing.duration)
                put("position", playing.position)
                put("at", playing.at + epoch)
                put("live", playing.live)
                put("seekable", playing.seekable)
                put("level", playing.level)
                put("muted", playing.muted)
                put("hidden", playing.hidden?.toString())
            }
        } ?: JsonNull)
        put("connected", view.connected)
        if (view.switchedOff) put("switchedOff", true)
        put("wish", view.wish?.let { buildJsonObject { put("source", it.source.name.lowercase()); put("name", it.name) } } ?: JsonNull)
        put("showing", view.showing?.let { buildJsonObject { put("source", it.source.name.lowercase()); put("name", it.name); put("held", it.held) } } ?: JsonNull)
        put("replace", view.replace)
        put("failure", view.failure?.let(::failure) ?: JsonNull)
        put("note", view.note?.name?.lowercase())
    }.toString()

    private fun JsonObjectBuilder.display(display: Display) {
        put("id", display.id)
        put("name", display.name)
        put("known", display.known)
        put("nearby", display.nearby)
        if (display.half != null) put("half", display.half)
    }

    private fun failure(failure: Failure) = buildJsonObject {
        put("reason", failure.reason.name.lowercase())
        failure.site?.let { put("site", it) }
        failure.retryAfter?.let { put("retryAfter", it) }
        failure.mode?.let { put("mode", mode(it)) }
    }

    private fun mode(mode: CastMode) = when (mode) {
        is CastMode.Url -> "url"
        is CastMode.Mirror -> "mirror"
        is CastMode.File -> "file"
        is CastMode.Other -> mode.name
    }

    /** Does what a line says. Says whether it was one of these. */
    fun act(desk: Desk, line: String, file: (String) -> OutgoingFile? = { null }): Boolean {
        val rest = line.substringAfter(' ', "").trim()
        when (line.substringBefore(' ')) {
            "open" -> desk.open(rest)
            "code" -> desk.code(rest)
            "display" -> desk.display(rest)
            "home" -> desk.home()
            "play" -> Content.link(rest)?.let(desk::show) ?: return false
            "file" -> file(rest)?.let { desk.show(Content.File(it)) } ?: return false
            "number" -> desk.number(rest)
            "pause" -> desk.paused(true)
            "resume" -> desk.paused(false)
            "seek" -> desk.seek(rest.toLong())
            "volume" -> desk.volume(rest.toInt())
            "stop" -> desk.stop()
            "replace" -> desk.replace()
            "cancel" -> desk.cancel()
            "retry" -> desk.retry()
            "again" -> desk.again()
            "forget" -> desk.forget(rest)
            else -> return false
        }
        return true
    }
}
