package sh.contrail.phone.ui

import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.Source

/** Everything that the screens can ask for. A picture of a screen needs none of it, so nothing happens by itself. */
interface Hands {
    // The displays.
    fun display(id: String) {}
    fun code(text: String, only: String?) {}
    fun typing() {}
    fun home() {}
    fun cancel() {}
    fun forget(id: String) {}

    // What to show.
    fun share(source: Source) {}
    fun pickPhoto() {}
    fun play(link: Content.Link) {}
    fun number(text: String) {}
    fun replace() {}
    fun stop() {}
    fun paused(paused: Boolean) {}
    fun seek(position: Long) {}
    fun volume(level: Int? = null, muted: Boolean? = null) {}
    fun turnCamera() {}

    /** Whether the sound goes along with a shared screen. */
    fun sound(on: Boolean) {}

    // After trouble.
    fun retry() {}
    fun again() {}
    fun other() {}
    fun systemSettings() {}

    // This device.
    fun name(name: String) {}

    /** Says what is wrong with the address, if something is. */
    fun server(address: String): String? = null
    fun beDisplay() {}
}

/** Where in the app somebody is, besides what the desk knows. */
enum class Page { MAIN, CODE, ADDRESS, SCAN, SETTINGS, NAME, SERVER, DISPLAYS, ABOUT }
