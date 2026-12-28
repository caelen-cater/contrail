package sh.contrail.engine.sending

import sh.contrail.engine.FileShelf
import sh.contrail.engine.LocalServer

/** Serves files to displays on this network, on a port that is open only while there is a file on it. */
class ShelfServer : Desk.Shelf {
    private val shelf = FileShelf()
    private val up = HashSet<String>()
    private var server: LocalServer? = null

    @Synchronized
    override fun put(file: OutgoingFile, host: String): String {
        val server = server ?: LocalServer(shelf).also { it.start(0) }.also { server = it }
        val path = shelf.add(file.size, file.mime ?: "application/octet-stream", file.open)
        up += path
        return "http://${if (':' in host) "[$host]" else host}:${server.port}$path"
    }

    @Synchronized
    override fun remove(address: String) {
        val path = path(address)
        shelf.remove(path)
        up -= path
        if (up.isEmpty()) {
            server?.close()
            server = null
        }
    }

    override fun wasAskedFor(address: String) = shelf.wasAskedFor(path(address))

    private fun path(address: String) = "/" + address.substringAfter("://").substringAfter('/')
}
