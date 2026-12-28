package sh.contrail.engine

import java.io.IOException
import java.io.InputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import sh.contrail.core.ContrailException
import sh.contrail.core.FileReply
import sh.contrail.core.FileRequest
import sh.contrail.core.encodeFileRequest
import sh.contrail.core.readFileReply

/**
 * The files of a sender, read over the data channel of a file cast (section 13 of the protocol).
 *
 * The player reads them like any stream, on threads of its own. A stream always has the next part
 * asked for while it hands out the one before, because a question and its answer cross the network.
 */
class ChannelFiles {
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private val reads = HashMap<Long, LinkedBlockingQueue<FileReply>>()
    private var send: ((ByteArray) -> Unit)? = null
    private var nextRead = 0L
    private var closed = false

    /** The channel is open. [send] writes one binary message to it. */
    fun opened(send: (ByteArray) -> Unit) = lock.withLock {
        this.send = send
        changed.signalAll()
    }

    fun message(data: ByteArray) {
        val reply = try {
            readFileReply(data)
        } catch (error: ContrailException) {
            return Log.error("the other device sent something on the file channel that makes no sense", error)
        }
        val id = when (reply) {
            is FileReply.Data -> reply.id
            is FileReply.End -> reply.id
            is FileReply.Failed -> reply.id
            is FileReply.Other -> return
        }
        lock.withLock { reads[id] }?.put(reply)
    }

    fun close() = lock.withLock {
        closed = true
        reads.values.forEach { it.put(GONE) }
        reads.clear()
        changed.signalAll()
    }

    /** Everything from [offset] to the end of a file that is [size] bytes long. */
    fun open(file: Long, offset: Long, size: Long): InputStream = Parts(file, offset, size)

    /** Waits for the channel, and for one of the few reads that may be open at once. */
    private fun ask(file: Long, offset: Long, length: Int): Pair<Long, LinkedBlockingQueue<FileReply>> {
        var left = TimeUnit.SECONDS.toNanos(PATIENCE)
        // Sending waits for the thread that brings the answers, so it must not hold the lock.
        val (id, answers, send) = lock.withLock {
            while (!closed && (send == null || reads.size >= MOST_READS)) {
                if (left <= 0) throw IOException("the file channel did not open")
                left = changed.awaitNanos(left)
            }
            if (closed) throw IOException("the file channel is closed")
            val id = nextRead++
            val answers = LinkedBlockingQueue<FileReply>()
            reads[id] = answers
            Triple(id, answers, send)
        }
        send?.invoke(encodeFileRequest(FileRequest.Read(id, file, offset, length.toLong())))
        return id to answers
    }

    private fun done(id: Long) = lock.withLock {
        reads.remove(id)
        changed.signalAll()
    }

    private fun cancel(id: Long) {
        val send = lock.withLock {
            changed.signalAll()
            if (reads.remove(id) != null) send else null
        }
        send?.invoke(encodeFileRequest(FileRequest.Cancel(id)))
    }

    private inner class Parts(private val file: Long, offset: Long, private val size: Long) : InputStream() {
        private inner class Part(val id: Long, val answers: LinkedBlockingQueue<FileReply>, var left: Int)

        private var asked = offset
        private val parts = ArrayDeque<Part>()
        private var piece = ByteArray(0)
        private var at = 0

        override fun read(): Int {
            val one = ByteArray(1)
            return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xff
        }

        override fun read(into: ByteArray, from: Int, length: Int): Int {
            if (length == 0) return 0
            while (at == piece.size) if (!next()) return -1
            val count = minOf(length, piece.size - at)
            piece.copyInto(into, from, at, at + count)
            at += count
            return count
        }

        /** Gets the next piece. False at the end of the file. */
        private fun next(): Boolean {
            while (parts.size < AHEAD && asked < size) {
                val length = minOf(size - asked, PART).toInt()
                val (id, answers) = ask(file, asked, length)
                parts += Part(id, answers, length)
                asked += length
            }
            val part = parts.firstOrNull() ?: return false
            when (val reply = part.answers.poll(PATIENCE, TimeUnit.SECONDS)) {
                is FileReply.Data -> {
                    if (reply.data.size > part.left) throw IOException("the other device sent more than was asked for")
                    part.left -= reply.data.size
                    piece = reply.data
                    at = 0
                }
                is FileReply.End -> {
                    parts.removeFirst()
                    done(part.id)
                    // The file may have been cut short since it was offered. What follows would be in the wrong place.
                    if (part.left > 0) throw IOException("the other device sent less than was asked for")
                }
                is FileReply.Failed -> throw IOException("the other device cannot read the file: ${reply.detail}")
                is FileReply.Other -> {}
                null -> throw IOException("the other device stopped answering")
            }
            return true
        }

        override fun close() {
            parts.forEach { cancel(it.id) }
            parts.clear()
            asked = size
            piece = ByteArray(0)
            at = 0
        }
    }

    private companion object {
        const val PART = 1L shl 20
        const val AHEAD = 2
        const val MOST_READS = 4
        const val PATIENCE = 20L
        val GONE = FileReply.Failed(0, "the connection was closed")
    }
}
