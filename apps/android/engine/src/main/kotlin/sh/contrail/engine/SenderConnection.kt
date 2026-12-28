package sh.contrail.engine

import okhttp3.OkHttpClient
import sh.contrail.core.Command
import sh.contrail.core.ContrailException
import sh.contrail.core.DeviceProfile
import sh.contrail.core.HttpResponse
import sh.contrail.core.LinkPhase
import sh.contrail.core.LinkTarget
import sh.contrail.core.SenderEvent
import sh.contrail.core.SenderLink
import sh.contrail.core.SenderOutput
import sh.contrail.core.StoredPairing

/**
 * A sender talking to one display. The phone app stands on this: the engine reaches the display
 * and keeps the connection, and the app says what to cast.
 *
 * [heard] is called on a thread of its own, in order.
 */
class SenderConnection(
    identity: ByteArray,
    profile: DeviceProfile,
    target: LinkTarget,
    client: OkHttpClient,
    private val loop: Loop,
    private val heard: Listener,
) : Wire.Events {
    interface Listener {
        fun event(event: SenderEvent)

        /** Keep this for the next time, unless it is a guest's: that one ends with the app. */
        fun paired(pairing: StoredPairing) {}

        /** This display does not know us any more. */
        fun forgotten(display: String) {}
    }

    private val link = SenderLink(identity, profile, target, loop.now)
    private val wire = Wire(loop, client, this)
    private var over = false

    init {
        loop.post(::followUp)
    }

    fun send(command: Command) = act { link.send(loop.now, command) }

    /** For everything else that the engine can do. */
    fun act(work: (SenderLink) -> Unit) = loop.post {
        if (over) return@post
        try {
            work(link)
        } catch (error: ContrailException) {
            Log.error("the display was not asked", error)
        }
        followUp()
    }

    /** The app came to the front, or the network is back. */
    fun hurry() = act { it.hurry(loop.now) }

    fun disconnect() = act { it.disconnect(loop.now) }

    /** Asks for the servers that a media connection may need. */
    fun fetchIceServers() = act { it.fetchIceServers(loop.now) }

    private fun followUp() {
        while (true) {
            when (val output = link.poll() ?: break) {
                is SenderOutput.Open -> wire.open(output.socket, output.url)
                is SenderOutput.SendBinary -> wire.send(output.socket, output.data)
                is SenderOutput.SendText -> wire.send(output.socket, output.text)
                is SenderOutput.Close -> wire.close(output.socket, output.code)
                is SenderOutput.Http -> wire.http(output.request)
                is SenderOutput.Save -> heard.paired(output.pairing)
                is SenderOutput.Forget -> heard.forgotten(output.receiver)
                is SenderOutput.Event -> heard.event(output.event)
            }
        }
        if (link.phase() == LinkPhase.ENDED && link.deadline() == null) {
            over = true
            loop.wakeAt(null) {}
            link.close()
            return
        }
        loop.wakeAt(link.deadline()) {
            if (over) return@wakeAt
            link.tick(loop.now)
            followUp()
        }
    }

    private fun happened(work: () -> Unit) {
        if (over) return
        work()
        followUp()
    }

    override fun opened(socket: Long) = happened { link.opened(loop.now, socket) }

    override fun binary(socket: Long, data: ByteArray) = happened { link.binary(loop.now, socket, data) }

    override fun text(socket: Long, text: String) = happened { link.text(loop.now, socket, text) }

    override fun closed(socket: Long, code: Int?) = happened { link.closed(loop.now, socket, code) }

    override fun answered(id: Long, response: HttpResponse?) = happened { link.httpDone(loop.now, id, response) }
}
