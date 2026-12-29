package sh.contrail.engine

import java.io.IOException
import java.nio.ByteBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChannelFilesTest {
    private val content = ByteArray(3_500_000) { (it * 7 % 251).toByte() }

    /** What a receiver asks for (section 13 of the protocol), as far as this test needs it. */
    private class Ask(bytes: ByteArray) {
        private val text = String(bytes, Charsets.ISO_8859_1)
        private val data = bytes
        val isRead = "read" in text
        val id = number("id").toInt()
        val offset = number("off")
        val length = number("len")

        private fun number(name: String): Long {
            var at = text.indexOf(name).takeIf { it >= 0 } ?: return 0
            at += name.length
            val head = data[at].toInt() and 0x1f
            val count = when (head) { 24 -> 1; 25 -> 2; 26 -> 4; 27 -> 8; else -> return head.toLong() }
            return (1..count).fold(0L) { sum, i -> sum shl 8 or (data[at + i].toLong() and 0xff) }
        }
    }

    private fun message(id: Int, kind: Int, data: ByteArray = ByteArray(0)): ByteArray = ByteBuffer.allocate(5 + data.size).putInt(id).put(kind.toByte()).put(data).array()

    /** Another device that has the file, on a channel of its own. */
    private fun sender(files: ChannelFiles): ChannelFiles.Channel = files.channel().also { channel ->
        channel.opened { bytes ->
            val ask = Ask(bytes)
            if (ask.isRead) thread {
                for (at in ask.offset until ask.offset + ask.length step 16_000) {
                    channel.message(message(ask.id, 0, content.copyOfRange(at.toInt(), minOf(at + 16_000, ask.offset + ask.length).toInt())))
                }
                channel.message(message(ask.id, 1))
            }
        }
    }

    private fun read(files: ChannelFiles) = CompletableFuture.supplyAsync { files.open(1, 0, content.size.toLong()).use { it.readBytes() } }

    @Test
    fun `a file goes on over the next connection, from where it was`() {
        val files = ChannelFiles()
        // The first one answers a part of the first question, and then says nothing more.
        val first = files.channel()
        first.opened { bytes -> Ask(bytes).let { if (it.isRead && it.offset == 0L) first.message(message(it.id, 0, content.copyOf(5_000))) } }
        val whole = read(files)
        Thread.sleep(200)
        first.closed()
        Thread.sleep(200)
        val second = sender(files)
        // Nobody hears the old one any more, whatever becomes of it.
        first.message(message(2, 2))
        first.closed()
        assertArrayEquals(content, whole.get(10, TimeUnit.SECONDS))

        // Another one that takes over while the last still works.
        val again = read(files)
        val third = sender(files)
        second.closed()
        assertArrayEquals(content, again.get(10, TimeUnit.SECONDS))
        third.closed()
    }

    @Test
    fun `the end of the cast ends whoever reads`() {
        val files = ChannelFiles()
        files.channel().opened {}
        val whole = read(files)
        Thread.sleep(200)
        files.close()
        val why = runCatching { whole.get(5, TimeUnit.SECONDS) }.exceptionOrNull()?.cause
        assertTrue("$why", why is IOException)
    }
}
