package sh.contrail.engine.sending

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import sh.contrail.core.IceServer
import sh.contrail.core.VideoCapability

/** Something that can be shown on a display. Closing it lets go of what it holds on this device. */
sealed interface Content : Closeable {
    val source: Source
    val name: String?

    /** This screen or this camera, for as long as [feed] is open. */
    class Live(override val source: Source, val feed: LiveFeed) : Content {
        override val name: String? get() = null
        override fun close() = feed.close()
    }

    class File(val file: OutgoingFile) : Content {
        override val source get() = Source.FILE
        override val name get() = file.name
        override fun close() = file.close()
    }

    data class Link(val url: String, val title: String) : Content {
        override val source get() = Source.LINK
        override val name get() = title
        override fun close() {}
    }

    companion object {
        /**
         * What a person typed as an address, made whole, with a title from its last part. `example.org/film.mp4` means
         * `https://example.org/film.mp4`. Nothing when a display could not open it.
         */
        fun link(text: String): Link? {
            val typed = text.trim()
            val whole = if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(typed) && !Regex("^[^/]+:\\d").containsMatchIn(typed)) typed else "https://$typed"
            val url = try {
                // People paste addresses with a space or an umlaut in them, and browsers take those.
                URI(whole.map { if (it.code in 33..126 && it !in "\"<>\\^`{|}") it.toString() else encoded(it) }.joinToString(""))
            } catch (_: URISyntaxException) {
                return null
            }
            val scheme = url.scheme?.lowercase()
            val host = url.host ?: return null
            if (scheme != "https" && scheme != "http") return null
            if ('.' !in host && host != "localhost" && !host.startsWith("[")) return null
            val address = url.toASCIIString()
            if (address.length > LONGEST) return null
            val last = url.rawPath.orEmpty().split('/').lastOrNull(String::isNotEmpty).orEmpty()
            val name = try {
                URLDecoder.decode(last.replace("+", "%2B"), "UTF-8")
            } catch (_: IllegalArgumentException) {
                last
            }
            return Link(address, withoutEnding(name).replace(Regex("[_+]+"), " ").trim().ifEmpty { host })
        }

        private fun encoded(char: Char) = char.toString().toByteArray().joinToString("") { "%%%02X".format(it) }

        /** `Harbour.mp4` gives `Harbour`. */
        fun withoutEnding(name: String): String = name.replace(Regex("(?<=.)\\.[a-zA-Z0-9]{2,5}$"), "")

        private const val LONGEST = 8192
    }
}

/** A file of this device. It is read from another thread, and more than once at a time. */
class OutgoingFile(
    val name: String,
    val size: Long,
    val mime: String?,
    /** What to do when nobody will read it any more. */
    private val done: () -> Unit = {},
    /** The bytes from here to the end. */
    val open: (offset: Long) -> InputStream,
) : Closeable {
    override fun close() = done()
}

/**
 * A file that has yet to be read from wherever it is, which can take a while. [dropped] is called when nobody waits for
 * it any more.
 */
class Reading(internal val dropped: () -> Unit = {})

/** A camera or a screen that is being filmed. It ends when it is closed, or when the system says so. */
interface LiveFeed : Closeable

/** Makes the media connections. Each one reports from any thread, for as long as it is open. */
interface MediaMaker {
    fun live(feed: LiveFeed, servers: List<IceServer>, terms: Terms, report: (MediaNews) -> Unit): MediaConnection

    fun files(servers: List<IceServer>, files: FileAnswers, report: (MediaNews) -> Unit): MediaConnection

    /** Whether this device still has this address. */
    fun isOurs(address: String): Boolean = try {
        NetworkInterface.getByInetAddress(InetAddress.getByName(address))?.isUp == true
    } catch (_: IOException) {
        false
    }

    /** Whether it is the address that the system would use now. Wi-Fi that has come back is better than what stood in for it. */
    fun isPreferred(address: String): Boolean = isOurs(address)

    /** What the display can take. */
    data class Terms(val video: List<VideoCapability>, val sound: Boolean, val held: Boolean)
}

/** The side of a WebRTC connection that offers and only sends (sections 12 and 13 of the protocol). */
interface MediaConnection : Closeable {
    fun answer(sdp: String)

    fun candidate(candidate: String, mid: String?, line: Int?)

    /** The display keeps the last picture while nothing is sent to it. */
    fun hold(held: Boolean)

    /** Says whether a server passes the media on. */
    fun askForPath(tell: (relayed: Boolean) -> Unit)
}

sealed interface MediaNews {
    data class Offer(val sdp: String) : MediaNews

    /** An empty one says that there are no more. */
    data class Candidate(val candidate: String, val mid: String?, val line: Int?) : MediaNews

    data class Connected(val up: Boolean) : MediaNews

    /** The media goes out from this address of ours now. */
    data class Way(val from: String) : MediaNews

    /** There is no way to the other device, or none any more. */
    data class NoPath(val detail: String) : MediaNews

    data class Failed(val failure: Failure) : MediaNews
}
