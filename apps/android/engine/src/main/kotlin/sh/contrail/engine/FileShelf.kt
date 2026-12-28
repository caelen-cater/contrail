package sh.contrail.engine

import java.io.InputStream
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

/**
 * The files that this device is casting, for a display on the same network that fetches them over
 * HTTP (section 13 of the protocol). Whoever does not know an address cannot guess it.
 */
class FileShelf : LocalServer.Shelf {
    private val items = ConcurrentHashMap<String, LocalServer.Item>()
    private val asked = ConcurrentHashMap.newKeySet<String>()
    private val random = SecureRandom()

    /** Puts a file up, and gives the path it can be fetched at until [remove]. */
    fun add(size: Long, mime: String, open: (Long) -> InputStream): String {
        val path = "/f/" + Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(24).also(random::nextBytes))
        items[path] = object : LocalServer.Item {
            override val size = size
            override val mime = mime
            override fun open(offset: Long) = open(offset)
        }
        return path
    }

    fun remove(path: String) {
        items.remove(path)
        asked.remove(path)
    }

    /** Whether anybody has come for it. */
    fun wasAskedFor(path: String) = path in asked

    override fun find(path: String): LocalServer.Item? = items[path]?.also { asked += path }
}
