package sh.contrail.shared.media.sending

import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import org.webrtc.DataChannel
import sh.contrail.core.IceServer
import sh.contrail.core.fileChannelLabel
import sh.contrail.engine.sending.FileAnswers
import sh.contrail.engine.sending.MediaNews

/** The data channel that a display reads files over (section 13 of the protocol). */
internal class FilePeer(rtc: SendingMedia.Rtc, files: FileAnswers, servers: List<IceServer>, tell: (MediaNews) -> Unit) : OutgoingPeer(rtc, servers, tell) {
    private val lock = ReentrantLock()
    private val room = lock.newCondition()
    private val channel = connection.createDataChannel(fileChannelLabel(), DataChannel.Init().apply { ordered = true })
    private val answers = files.Channel(::send)

    @Volatile
    private var open = true

    init {
        channel.registerObserver(object : DataChannel.Observer {
            override fun onMessage(buffer: DataChannel.Buffer) = answers.message(ByteArray(buffer.data.remaining()).also(buffer.data::get))

            override fun onBufferedAmountChange(before: Long) = lock.withLock { room.signalAll() }

            override fun onStateChange() {
                if (channel.state() == DataChannel.State.CLOSED) shut()
            }
        })
        offer()
    }

    /**
     * Waits while the channel is full. Called on the threads of [FileAnswers]. The channel itself is asked without the
     * lock: it answers on a thread that may be waiting for that lock to say that there is room again.
     */
    private fun send(message: ByteArray): Boolean = try {
        while (open && channel.bufferedAmount() > MOST_WAITING - message.size) lock.withLock { room.await(20, TimeUnit.MILLISECONDS) }
        open && channel.send(DataChannel.Buffer(ByteBuffer.wrap(message), true))
    } catch (_: InterruptedException) {
        false
    }

    private fun shut() {
        open = false
        answers.close()
        lock.withLock { room.signalAll() }
    }

    override fun hold(held: Boolean) {}

    override fun close() {
        // Nobody may still be sending when the channel is taken apart.
        shut()
        rtc.later {
            answers.awaitEnd()
            channel.unregisterObserver()
            channel.dispose()
        }
        super.close()
    }

    private companion object {
        /** The most that may wait in the channel. */
        const val MOST_WAITING = 1024 * 1024
    }
}
