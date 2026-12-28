package sh.contrail.engine.sending

import java.io.IOException
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import sh.contrail.core.ContrailException
import sh.contrail.core.FileReply
import sh.contrail.core.FileRequest
import sh.contrail.core.encodeFileReply
import sh.contrail.core.fileDataLimit
import sh.contrail.core.readFileRequest
import sh.contrail.engine.Log

/**
 * The files of a cast, as a display asks for them over a data channel (section 13 of the protocol). It outlives a
 * connection that has to be made again. [gone] is called when a file cannot be read any more.
 */
class FileAnswers(private val gone: (String) -> Unit) {
    private val files = ConcurrentHashMap<Long, OutgoingFile>()

    /** The display may read this file from now on. */
    fun offer(id: Long, file: OutgoingFile) {
        files[id] = file
    }

    /**
     * What answers on one channel. [send] writes one message. It may wait while the channel is full, and says whether
     * the channel is still open.
     */
    inner class Channel(private val send: (ByteArray) -> Boolean) : AutoCloseable {
        private val work: ExecutorService = Executors.newFixedThreadPool(MOST_READS) { Thread(it, "contrail-file").apply { isDaemon = true } }
        private val open = ConcurrentHashMap.newKeySet<Long>()

        fun message(data: ByteArray) {
            val request = try {
                readFileRequest(data)
            } catch (error: ContrailException) {
                return Log.error("the display asked for something on the file channel that makes no sense", error)
            }
            when (request) {
                is FileRequest.Read -> {
                    if (open.size >= MOST_WAITING || !open.add(request.id)) return
                    try {
                        work.execute { answer(request) }
                    } catch (_: RejectedExecutionException) {
                        // The channel has just closed.
                    }
                }
                is FileRequest.Cancel -> open.remove(request.id)
                is FileRequest.Other -> {}
            }
        }

        override fun close() {
            open.clear()
            work.shutdownNow()
        }

        /** Waits until nobody sends anything any more. Call [close] first. */
        fun awaitEnd() {
            work.awaitTermination(2, TimeUnit.SECONDS)
        }

        private fun answer(read: FileRequest.Read) {
            val file = files[read.file] ?: return finish(FileReply.Failed(read.id, "no such file"))
            try {
                var left = minOf(read.length, file.size - read.offset).coerceAtLeast(0)
                if (left > 0) file.open(read.offset).use { stream ->
                    while (left > 0) {
                        val piece = stream.piece(minOf(left, fileDataLimit().toLong()).toInt())
                        if (read.id !in open || !send(encodeFileReply(FileReply.Data(read.id, piece)))) return
                        left -= piece.size
                    }
                }
                finish(FileReply.End(read.id))
            } catch (error: IOException) {
                finish(FileReply.Failed(read.id, "the file cannot be read any more"))
                gone(error.toString())
            } catch (error: SecurityException) {
                // The app that lent us the file has taken it back.
                finish(FileReply.Failed(read.id, "the file may not be read any more"))
                gone(error.toString())
            }
        }

        private fun finish(reply: FileReply) {
            val id = when (reply) {
                is FileReply.End -> reply.id
                is FileReply.Failed -> reply.id
                else -> return
            }
            if (open.remove(id)) {
                val sent = send(encodeFileReply(reply))
                if (!sent) Log.info("the file channel is closed")
            }
        }

        private fun InputStream.piece(size: Int): ByteArray {
            val piece = ByteArray(size)
            var at = 0
            while (at < size) {
                val read = read(piece, at, size - at)
                if (read < 0) throw IOException("the file is shorter than it was")
                at += read
            }
            return piece
        }
    }

    private companion object {
        /** The most that a display may ask for at once. One that was cancelled may still be on its way out. */
        const val MOST_READS = 4
        const val MOST_WAITING = 16
    }
}
