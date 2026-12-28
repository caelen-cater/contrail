package sh.contrail.engine

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * The port of this device on its own network: a WebSocket at `/v1/ws` for senders nearby
 * (section 6 of the protocol), and the files that this device is casting (section 13).
 *
 * Android has no HTTP server, and two requests are too few to bring one along for.
 */
class LocalServer(
    private val shelf: Shelf = Shelf.EMPTY,
    private val onSocket: ((DirectSocket) -> Unit)? = null,
) : Closeable {
    /** What can be fetched here. */
    fun interface Shelf {
        /** The file at this path, such as `/f/3kq...`, or nothing. */
        fun find(path: String): Item?

        companion object {
            val EMPTY = Shelf { null }
        }
    }

    interface Item {
        val size: Long
        val mime: String

        /** The bytes from [offset] on. It may throw anything when they are gone. */
        fun open(offset: Long): InputStream
    }

    private val threads = Executors.newCachedThreadPool { work -> Thread(work, "contrail-server").apply { isDaemon = true } }
    private val room = Semaphore(MOST_CONNECTIONS)
    private val open = ConcurrentHashMap.newKeySet<Socket>()

    @Volatile
    private var server: ServerSocket? = null

    /** Nobody waits at the port any more. */
    private val quiet = CountDownLatch(1)

    val port: Int get() = server?.localPort ?: 0

    /** Listens on [wanted], or on any free port when something else has it. Gives the port. */
    fun start(wanted: Int): Int {
        val socket = try {
            bind(wanted)
        } catch (_: IOException) {
            Log.info("port $wanted is taken, so another one is used")
            bind(0)
        }
        server = socket
        threads.execute {
            accept(socket)
            quiet.countDown()
        }
        return socket.localPort
    }

    private fun bind(port: Int): ServerSocket {
        val socket = ServerSocket()
        try {
            // A receiver that restarts wants its old port, which the system would keep back for a minute.
            socket.reuseAddress = true
            socket.bind(InetSocketAddress(port))
        } catch (error: IOException) {
            socket.close()
            throw error
        }
        return socket
    }

    /** Lets nobody else in, and frees the port. Whoever is connected stays until [close]. */
    fun stopListening() {
        server?.close() ?: return
        server = null
        // The system keeps the port until the thread that waits at it has noticed.
        quiet.await(1, TimeUnit.SECONDS)
    }

    override fun close() {
        stopListening()
        open.forEach { it.closeQuietly() }
        threads.shutdownNow()
    }

    private fun accept(server: ServerSocket) {
        while (!server.isClosed) {
            val socket = try {
                server.accept()
            } catch (_: IOException) {
                continue
            }
            if (!room.tryAcquire()) {
                socket.closeQuietly()
                continue
            }
            open += socket
            try {
                threads.execute {
                    try {
                        serve(socket)
                    } catch (_: IOException) {
                        // The other side left. It will say so if it wants anything else.
                    } catch (error: RuntimeException) {
                        // Android ends an app when one of its threads does.
                        Log.error("a request failed", error)
                    } finally {
                        socket.closeQuietly()
                        open -= socket
                        room.release()
                    }
                }
            } catch (_: RejectedExecutionException) {
                socket.closeQuietly()
            }
        }
    }

    private fun serve(socket: Socket) {
        socket.tcpNoDelay = true
        socket.soTimeout = PATIENCE
        val input = BufferedInputStream(socket.getInputStream())
        val output = socket.getOutputStream()
        while (true) {
            val request = Request.read(input) ?: return
            val path = request.path
            if (path == "/v1/ws" && onSocket != null) {
                val key = request.header("sec-websocket-key")
                if (request.method != "GET" || key == null || !request.header("upgrade").equals("websocket", ignoreCase = true)) {
                    return output.answer(426, "Upgrade Required", listOf("Upgrade: websocket", "Connection: Upgrade"))
                }
                output.write(
                    ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                        "Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n").toByteArray(),
                )
                output.flush()
                socket.soTimeout = 0
                return Direct(socket, input, output).run(onSocket)
            }
            if (request.method != "GET" && request.method != "HEAD") return output.answer(405, "Method Not Allowed", listOf("Allow: GET, HEAD"))
            val item = shelf.find(path)
            if (item == null) output.answer(404, "Not Found", emptyList(), last = false) else output.item(item, request)
            if (request.header("connection").equals("close", ignoreCase = true)) return
        }
    }

    private fun OutputStream.answer(status: Int, words: String, headers: List<String>, last: Boolean = true) {
        val lines = headers + "Content-Length: 0" + if (last) listOf("Connection: close") else emptyList()
        write("HTTP/1.1 $status $words\r\n${lines.joinToString("\r\n")}\r\n\r\n".toByteArray())
        flush()
    }

    private fun OutputStream.item(item: Item, request: Request) {
        val wanted = Range.read(request.header("range"), item.size)
        if (wanted == Range.NONE) return answer(416, "Range Not Satisfiable", listOf("Content-Range: bytes */${item.size}"), last = false)
        val range = wanted ?: Range(0, item.size)
        val file = if (request.method != "GET") null else try {
            item.open(range.from)
        } catch (error: Exception) {
            // The app that lent us the file may take it back at any time, or have lost it itself.
            Log.error("the file cannot be read any more", error)
            return answer(410, "Gone", emptyList(), last = false)
        }
        val head = buildList {
            add(if (wanted == null) "HTTP/1.1 200 OK" else "HTTP/1.1 206 Partial Content")
            add("Content-Type: ${item.mime}")
            add("Content-Length: ${range.length}")
            add("Accept-Ranges: bytes")
            add("Cache-Control: no-store")
            if (wanted != null) add("Content-Range: bytes ${range.from}-${range.from + range.length - 1}/${item.size}")
        }
        file.use {
            write((head.joinToString("\r\n") + "\r\n\r\n").toByteArray())
            if (file != null) {
                val buffer = ByteArray(64 * 1024)
                var left = range.length
                while (left > 0) {
                    val read = file.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
                    // Fewer bytes than promised: the connection has to go, or the rest would be read as an answer.
                    if (read < 0) throw EOFException()
                    write(buffer, 0, read)
                    left -= read
                }
            }
        }
        flush()
    }

    private class Request(val method: String, val path: String, private val headers: Map<String, String>) {
        fun header(name: String) = headers[name]

        companion object {
            /** Nothing when the other side is done, or when what it sent is not a request. */
            fun read(input: InputStream): Request? {
                var left = LONGEST_HEAD
                fun line(): String? {
                    val line = StringBuilder()
                    while (true) {
                        val byte = input.read()
                        if (byte < 0 || --left < 0) return null
                        if (byte == '\n'.code) return line.removeSuffix("\r").toString()
                        line.append(byte.toChar())
                    }
                }
                val first = line()?.split(' ') ?: return null
                if (first.size != 3 || !first[2].startsWith("HTTP/1.")) return null
                val headers = HashMap<String, String>()
                while (true) {
                    val line = line() ?: return null
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon <= 0) return null
                    headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                }
                return Request(first[0], first[1].substringBefore('?'), headers)
            }
        }
    }

    internal data class Range(val from: Long, val length: Long) {
        companion object {
            val NONE = Range(-1, -1)

            /** Nothing when the whole file is wanted, and [NONE] when the file has nothing there. */
            fun read(header: String?, size: Long): Range? {
                // Several ranges at once are allowed to be answered with the whole file.
                val asked = header?.removePrefix("bytes=")?.takeIf { it != header && ',' !in it } ?: return null
                val (from, to) = asked.split('-', limit = 2).takeIf { it.size == 2 }?.map { it.trim() } ?: return null
                if (from.isEmpty()) {
                    val last = to.toLongOrNull() ?: return null
                    if (last <= 0 || size == 0L) return NONE
                    return Range(maxOf(0, size - last), minOf(last, size))
                }
                val start = from.toLongOrNull() ?: return null
                val end = if (to.isEmpty()) size - 1 else to.toLongOrNull() ?: return null
                if (start >= size) return NONE
                if (end < start) return null
                return Range(start, minOf(end, size - 1) - start + 1)
            }
        }
    }

    /** One WebSocket, from the server's side (RFC 6455). It is read on the thread of its connection and written on another. */
    private inner class Direct(
        private val socket: Socket,
        private val input: InputStream,
        private val output: OutputStream,
    ) : DirectSocket {
        private val queue = LinkedBlockingQueue<ByteArray>()
        private val waiting = AtomicLong()
        private val saidGoodbye = AtomicBoolean()

        /** Whoever adopts the socket does that on a thread of its own, and nothing may be lost until then. */
        private val listener = CompletableFuture<DirectSocket.Listener>()

        fun run(adopt: (DirectSocket) -> Unit) {
            threads.execute(::write)
            adopt(this)
            val ear = try {
                listener.get(PATIENCE.toLong(), TimeUnit.MILLISECONDS)
            } catch (_: Exception) {
                return queue.put(END)
            }
            var code: Int? = null
            try {
                code = read(ear)
            } catch (_: IOException) {
                // Gone without a word, which is what no code means.
            } finally {
                ear.closed(code)
                queue.put(END)
            }
        }

        override fun listen(listener: DirectSocket.Listener) {
            this.listener.complete(listener)
        }

        override fun send(data: ByteArray) = frame(BINARY, data)

        override fun send(text: String) = frame(TEXT, text.toByteArray())

        override fun close(code: Int) {
            if (saidGoodbye.compareAndSet(false, true)) enqueue(encode(CLOSE, byteArrayOf((code shr 8).toByte(), code.toByte())))
            queue.put(END)
        }

        private fun frame(kind: Int, data: ByteArray) {
            if (!saidGoodbye.get()) enqueue(encode(kind, data))
        }

        private fun enqueue(frame: ByteArray) {
            // Someone who does not read what is sent to them is cut off, before the memory is full of it.
            if (waiting.addAndGet(frame.size.toLong()) > MOST_WAITING) socket.closeQuietly() else queue.put(frame)
        }

        private fun write() {
            try {
                while (true) {
                    val frame = queue.take()
                    if (frame === END) break
                    output.write(frame)
                    if (queue.isEmpty()) output.flush()
                    waiting.addAndGet(-frame.size.toLong())
                }
                // The other side gets a moment to answer the goodbye.
                socket.soTimeout = 2_000
            } catch (_: IOException) {
                socket.closeQuietly()
            } catch (_: InterruptedException) {
                socket.closeQuietly()
            }
        }

        /** Reads until the other side says goodbye, and gives the code it said it with. */
        private fun read(ear: DirectSocket.Listener): Int? {
            var message: ByteArrayOutputStream? = null
            var kind = 0
            while (true) {
                val first = byte()
                val second = byte()
                val opcode = first and 0x0f
                val length = when (val short = second and 0x7f) {
                    126 -> (byte() shl 8 or byte()).toLong()
                    127 -> (0 until 8).fold(0L) { sum, _ -> sum shl 8 or byte().toLong() }
                    else -> short.toLong()
                }
                // A browser masks everything, and nobody here has agreed on an extension.
                if (second and 0x80 == 0 || first and 0x70 != 0) return refuse(1002)
                if (length !in 0..LARGEST_MESSAGE) return refuse(1009)
                val mask = ByteArray(4).also(::fill)
                val data = ByteArray(length.toInt()).also(::fill)
                for (i in data.indices) data[i] = (data[i].toInt() xor mask[i and 3].toInt()).toByte()
                val last = first and 0x80 != 0
                when (opcode) {
                    PING -> frame(PONG, data)
                    PONG -> {}
                    CLOSE -> {
                        val code = if (data.size >= 2) (data[0].toInt() and 0xff shl 8) or (data[1].toInt() and 0xff) else null
                        close(code ?: 1000)
                        return code
                    }
                    TEXT, BINARY -> {
                        if (message != null) return refuse(1002)
                        if (last) {
                            ear.deliver(opcode, data)
                        } else {
                            kind = opcode
                            message = ByteArrayOutputStream().apply { write(data) }
                        }
                    }
                    0 -> {
                        val whole = message ?: return refuse(1002)
                        if (whole.size() + data.size > LARGEST_MESSAGE) return refuse(1009)
                        whole.write(data)
                        if (last) {
                            message = null
                            ear.deliver(kind, whole.toByteArray())
                        }
                    }
                    else -> return refuse(1002)
                }
            }
        }

        private fun DirectSocket.Listener.deliver(kind: Int, data: ByteArray) =
            if (kind == TEXT) text(String(data)) else binary(data)

        /** What is still on its way is read and dropped, or the connection would be reset before the reason arrives. */
        private fun refuse(code: Int): Int? {
            close(code)
            val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(2)
            val rest = ByteArray(16 * 1024)
            do {
                val read = input.read(rest)
            } while (read >= 0 && System.nanoTime() < until)
            return null
        }

        private fun byte(): Int = input.read().also { if (it < 0) throw EOFException() }

        private fun fill(bytes: ByteArray) {
            var at = 0
            while (at < bytes.size) {
                val read = input.read(bytes, at, bytes.size - at)
                if (read < 0) throw EOFException()
                at += read
            }
        }
    }

    companion object {
        private const val MOST_CONNECTIONS = 64
        private const val PATIENCE = 30_000
        private const val LONGEST_HEAD = 16 * 1024
        private const val LARGEST_MESSAGE = 1L shl 20
        private const val MOST_WAITING = 8L shl 20
        private const val TEXT = 1
        private const val BINARY = 2
        private const val CLOSE = 8
        private const val PING = 9
        private const val PONG = 10
        private val END = ByteArray(0)

        internal fun acceptKey(key: String): String = Base64.getEncoder().encodeToString(
            MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()),
        )

        private fun encode(kind: Int, data: ByteArray): ByteArray {
            val size = data.size
            val head = when {
                size < 126 -> byteArrayOf((0x80 or kind).toByte(), size.toByte())
                size < 65_536 -> byteArrayOf((0x80 or kind).toByte(), 126, (size shr 8).toByte(), size.toByte())
                else -> ByteArray(10).also {
                    it[0] = (0x80 or kind).toByte()
                    it[1] = 127
                    for (i in 0 until 8) it[9 - i] = (size.toLong() shr (8 * i)).toByte()
                }
            }
            return head + data
        }

        private fun Socket.closeQuietly() = try {
            close()
        } catch (_: IOException) {
        }
    }
}
