package sh.contrail.engine

import java.io.InputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalServerTest {
    private val shelf = FileShelf()
    private val sockets = LinkedBlockingQueue<DirectSocket>()
    private val server = LocalServer(shelf) { sockets.put(it) }
    private val port = server.start(0)
    private val client = OkHttpClient()
    private val file = ByteArray(300_000) { (it * 31).toByte() }

    @After
    fun close() = server.close()

    private fun get(path: String, range: String? = null, method: String = "GET"): Response {
        val request = Request.Builder().url("http://127.0.0.1:$port$path").method(method, null)
        range?.let { request.header("Range", it) }
        return client.newCall(request.build()).execute()
    }

    private fun put() = shelf.add(file.size.toLong(), "video/mp4") { offset -> file.inputStream(offset.toInt(), file.size - offset.toInt()) }

    @Test
    fun `a file can be fetched whole and in parts`() {
        val path = put()
        get(path).use {
            assertEquals(200, it.code)
            assertEquals("video/mp4", it.header("Content-Type"))
            assertArrayEquals(file, it.body.bytes())
        }
        get(path, "bytes=1000-1999").use {
            assertEquals(206, it.code)
            assertEquals("bytes 1000-1999/300000", it.header("Content-Range"))
            assertArrayEquals(file.copyOfRange(1000, 2000), it.body.bytes())
        }
        get(path, "bytes=299990-").use { assertArrayEquals(file.copyOfRange(299_990, 300_000), it.body.bytes()) }
        get(path, "bytes=-10").use { assertArrayEquals(file.copyOfRange(299_990, 300_000), it.body.bytes()) }
        get(path, "bytes=300000-").use {
            assertEquals(416, it.code)
            assertEquals("bytes */300000", it.header("Content-Range"))
        }
        get(path, method = "HEAD").use {
            assertEquals("300000", it.header("Content-Length"))
            assertEquals(0, it.body.bytes().size)
        }
    }

    @Test
    fun `a file that was taken down is gone`() {
        val path = put()
        shelf.remove(path)
        get(path).use { assertEquals(404, it.code) }
        get("/").use { assertEquals(404, it.code) }
    }

    @Test
    fun `a file whose owner has taken it back is gone, and the server goes on`() {
        val uncaught = LinkedBlockingQueue<Throwable>()
        val before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { _, error -> uncaught.put(error) }
        try {
            val lent = shelf.add(300_000, "video/mp4") { throw SecurityException("no longer yours") }
            get(lent).use { assertEquals(410, it.code) }
            get(lent, "bytes=1000-1999").use { assertEquals(410, it.code) }
            val lost = shelf.add(300_000, "video/mp4") { object : InputStream() { override fun read(): Int = throw IllegalStateException("its provider has died") } }
            assertTrue(runCatching { get(lost).use { it.body.bytes() } }.isFailure)
            get(put(), "bytes=0-9").use { assertEquals(206, it.code) }
            assertNull("Android would have ended the app", uncaught.poll(300, TimeUnit.MILLISECONDS))
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(before)
        }
    }

    @Test
    fun `its port is free at once for the next one, while the last words are still being said`() {
        val ear = Ear()
        connect(ear)
        val ours = sockets.poll(5, TimeUnit.SECONDS)!!
        ours.listen(Heard())
        server.stopListening()
        val next = LocalServer(shelf)
        try {
            assertEquals(port, next.start(port))
            ours.send("goodbye")
            assertEquals("goodbye", ear.next())
        } finally {
            next.close()
        }
    }

    private class Ear : WebSocketListener() {
        val heard = LinkedBlockingQueue<Any>()
        override fun onMessage(webSocket: WebSocket, text: String) = heard.put(text)
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) = heard.put(bytes)
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            heard.put(code)
            webSocket.close(1000, null)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = heard.put(t)
        fun next(): Any? = heard.poll(5, TimeUnit.SECONDS)
    }

    private class Heard : DirectSocket.Listener {
        val heard = LinkedBlockingQueue<Any>()
        override fun binary(data: ByteArray) = heard.put(data.toByteString())
        override fun text(text: String) = heard.put(text)
        override fun closed(code: Int?) = heard.put(code ?: -1)
        fun next(): Any? = heard.poll(5, TimeUnit.SECONDS)
    }

    private fun connect(ear: Ear): WebSocket =
        client.newWebSocket(Request.Builder().url("ws://127.0.0.1:$port/v1/ws").build(), ear)

    @Test
    fun `both sides of a socket hear each other`() {
        val ear = Ear()
        val theirs = connect(ear)
        theirs.send("before anyone listens")
        val ours = sockets.poll(5, TimeUnit.SECONDS)!!
        val heard = Heard()
        ours.listen(heard)
        assertEquals("before anyone listens", heard.next())
        for (size in listOf(0, 1, 125, 126, 65_535, 65_536, 200_000)) {
            val message = ByteArray(size) { (it * 7).toByte() }.toByteString()
            theirs.send(message)
            assertEquals(message, heard.next())
            ours.send(message.toByteArray())
            assertEquals(message, ear.next())
        }
        ours.send("ping")
        assertEquals("ping", ear.next())
        theirs.close(4001, "replaced")
        assertEquals(4001, heard.next())
    }

    @Test
    fun `what was sent before the goodbye arrives`() {
        val ear = Ear()
        connect(ear)
        val ours = sockets.poll(5, TimeUnit.SECONDS)!!
        ours.listen(Heard())
        ours.send("last words")
        ours.close(1001)
        assertEquals("last words", ear.next())
        assertEquals(1001, ear.next())
        assertNull(ear.heard.poll(100, TimeUnit.MILLISECONDS))
    }

    @Test
    fun `a message that is far too large closes the socket`() {
        val ear = Ear()
        val theirs = connect(ear)
        sockets.poll(5, TimeUnit.SECONDS)!!.listen(Heard())
        theirs.send(ByteArray(2 shl 20).toByteString())
        assertEquals(1009, ear.next())
    }

    @Test
    fun `the answer to a handshake is the one of the standard`() {
        assertEquals("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", LocalServer.acceptKey("dGhlIHNhbXBsZSBub25jZQ=="))
    }
}
