package sh.contrail.engine

import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import sh.contrail.core.HttpRequest
import sh.contrail.core.HttpResponse

/** A socket that someone nearby has opened to us. [LocalServer] makes them. */
interface DirectSocket {
    fun listen(listener: Listener)
    fun send(data: ByteArray)
    fun send(text: String)

    /** Closes it after what was sent before. */
    fun close(code: Int)

    interface Listener {
        fun binary(data: ByteArray)
        fun text(text: String)
        fun closed(code: Int?)
    }
}

/** Does what an engine wants of the network, and says on the [loop] what came of it. */
class Wire(private val loop: Loop, client: OkHttpClient, private val heard: Events) {
    interface Events {
        fun opened(socket: Long)
        fun binary(socket: Long, data: ByteArray)
        fun text(socket: Long, text: String)
        fun closed(socket: Long, code: Int?)
        fun answered(id: Long, response: HttpResponse?)
    }

    private sealed interface Line {
        class Out(val socket: WebSocket, val url: String) : Line
        class In(val socket: DirectSocket) : Line
    }

    // The engine has a keepalive of its own, which finds out sooner than a timeout here would.
    private val sockets = client.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    private val requests = client.newBuilder().callTimeout(10, TimeUnit.SECONDS).build()
    private val lines = HashMap<Long, Line>()

    fun open(socket: Long, url: String) {
        val request = try {
            Request.Builder().url(url).build()
        } catch (_: IllegalArgumentException) {
            return loop.post { heard.closed(socket, null) }
        }
        lines[socket] = Line.Out(sockets.newWebSocket(request, Ear(socket)), url)
    }

    /** Where the sockets that were opened from here lead to. */
    fun addresses(): List<String> = lines.values.filterIsInstance<Line.Out>().map { it.url }

    /** A sender nearby is already connected, so there is nothing to wait for. */
    fun adopt(socket: Long, direct: DirectSocket) {
        lines[socket] = Line.In(direct)
        direct.listen(object : DirectSocket.Listener {
            override fun binary(data: ByteArray) = whileOpen(socket) { heard.binary(socket, data) }
            override fun text(text: String) = whileOpen(socket) { heard.text(socket, text) }
            override fun closed(code: Int?) = gone(socket, code)
        })
    }

    fun send(socket: Long, data: ByteArray) {
        when (val line = lines[socket]) {
            is Line.Out -> line.socket.send(data.toByteString())
            is Line.In -> line.socket.send(data)
            null -> {}
        }
    }

    fun send(socket: Long, text: String) {
        when (val line = lines[socket]) {
            is Line.Out -> line.socket.send(text)
            is Line.In -> line.socket.send(text)
            null -> {}
        }
    }

    /** Both kinds write what is waiting before they close. */
    fun close(socket: Long, code: Int) {
        when (val line = lines.remove(socket)) {
            is Line.Out -> line.socket.close(code, null)
            is Line.In -> line.socket.close(code)
            null -> {}
        }
    }

    fun http(request: HttpRequest) {
        val http = try {
            Request.Builder().url(request.url).method(request.method, request.body?.toRequestBody(JSON))
        } catch (_: IllegalArgumentException) {
            return loop.post { heard.answered(request.id, null) }
        }
        request.bearer?.let { http.header("Authorization", "Bearer $it") }
        requests.newCall(http.build()).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = done(null)

            override fun onResponse(call: Call, response: Response) = done(
                try {
                    val wait = response.header("Retry-After")?.toLongOrNull()
                    response.use { HttpResponse(status = it.code, retryAfter = wait, body = it.body.bytes()) }
                } catch (_: IOException) {
                    null
                },
            )

            private fun done(answer: HttpResponse?) = loop.post { heard.answered(request.id, answer) }
        })
    }

    private fun whileOpen(socket: Long, work: () -> Unit) = loop.post { if (socket in lines) work() }

    private fun gone(socket: Long, code: Int?) = loop.post { if (lines.remove(socket) != null) heard.closed(socket, code) }

    private inner class Ear(private val socket: Long) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = whileOpen(socket) { heard.opened(socket) }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) =
            whileOpen(socket) { heard.binary(socket, bytes.toByteArray()) }

        override fun onMessage(webSocket: WebSocket, text: String) = whileOpen(socket) { heard.text(socket, text) }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            // 1005 stands for "no code was given", which the engine knows as none.
            gone(socket, code.takeUnless { it == 1005 })
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            Log.info("a connection to the server ended: ${t.javaClass.simpleName}")
            gone(socket, null)
        }
    }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
