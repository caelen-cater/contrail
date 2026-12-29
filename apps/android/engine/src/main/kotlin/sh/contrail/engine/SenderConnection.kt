package sh.contrail.engine

import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketException
import okhttp3.OkHttpClient
import sh.contrail.core.Command
import sh.contrail.core.ContrailException
import sh.contrail.core.DeviceProfile
import sh.contrail.core.HttpResponse
import sh.contrail.core.LinkPhase
import sh.contrail.core.LinkRoute
import sh.contrail.core.LinkTarget
import sh.contrail.core.SenderEvent
import sh.contrail.core.SenderLink
import sh.contrail.core.SenderOutput
import sh.contrail.core.StoredPairing

/**
 * A sender talking to one display: the engine reaches the display and keeps the connection, and whoever has it says
 * what to cast.
 *
 * It belongs to the thread of the [loop], and so do all calls. What the display says waits in [poll] until somebody
 * takes it, so that nothing happens in the middle of something else. [onNews] says that something has come in.
 *
 * With [hold] the display asks nobody about this device before [proceed].
 */
class SenderConnection(
    identity: ByteArray,
    profile: DeviceProfile,
    target: LinkTarget,
    client: OkHttpClient,
    private val loop: Loop,
    hold: Boolean = false,
    private val onNews: () -> Unit,
) : Wire.Events {
    sealed interface News {
        data class Event(val event: SenderEvent) : News

        /** Keep this for the next time, unless it is a guest's: that one ends with the app. */
        data class Paired(val pairing: StoredPairing) : News

        /** This display does not know us any more. */
        data object Forgotten : News
    }

    private val link = SenderLink(identity, profile, target, loop.now).also { if (hold) it.hold() }
    private val wire = Wire(loop, client, this)
    private val alarm = loop.Alarm()
    private val news = ArrayDeque<News>()
    private var over = false

    init {
        // Whoever makes one wants to have it before it speaks.
        loop.post { happened {} }
    }

    fun poll(): News? = news.removeFirstOrNull()

    /** Gives the number that the answer comes with, or nothing if this cannot be said. */
    fun send(command: Command): Long? {
        if (over) return null
        return try {
            link.send(loop.now, command)
        } catch (error: ContrailException) {
            Log.error("the display was not asked", error)
            null
        }.also { followUp() }
    }

    /** Whether the display has said that it is being switched off, and is not back. */
    val isSwitchedOff get() = !over && link.isSwitchedOff()

    /** What this device is called from now on. */
    fun rename(name: String) = act { it.rename(loop.now, name) }

    fun proceed() = act { it.proceed(loop.now) }

    /** The app came to the front, or the network is back. */
    fun hurry() = act { it.hurry(loop.now) }

    fun disconnect() = act { it.disconnect(loop.now) }

    /** Forgets each other. The link ends with that. */
    fun forget() = act { it.forget(loop.now) }

    /** Asks for the servers that a media connection may need. */
    fun fetchIceServers() = act { it.fetchIceServers(loop.now) }

    /** Where the display listens on this network, as `<address>:<port>`. */
    fun setAddresses(addresses: List<String>) = act { it.setAddresses(loop.now, addresses) }

    /** The address of this device that the display is talking to, when nothing is in between. */
    fun localAddress(): String? {
        if (over || link.route() != LinkRoute.DIRECT) return null
        val relay = link.pairing()?.relay?.substringAfter("://")
        val direct = wire.addresses().firstOrNull { it.startsWith("ws://") && it.authority() != relay } ?: return null
        return wayTo(direct.authority())
    }

    private fun act(work: (SenderLink) -> Unit) {
        if (over) return
        work(link)
        followUp()
    }

    private fun followUp() {
        while (true) {
            when (val output = link.poll() ?: break) {
                is SenderOutput.Open -> wire.open(output.socket, output.url)
                is SenderOutput.SendBinary -> wire.send(output.socket, output.data)
                is SenderOutput.SendText -> wire.send(output.socket, output.text)
                is SenderOutput.Close -> wire.close(output.socket, output.code)
                is SenderOutput.Http -> wire.http(output.request)
                is SenderOutput.Save -> news += News.Paired(output.pairing)
                is SenderOutput.Forget -> news += News.Forgotten
                is SenderOutput.Event -> news += News.Event(output.event)
            }
        }
        if (link.phase() == LinkPhase.ENDED && link.deadline() == null) {
            over = true
            alarm.set(null) {}
            link.close()
            return
        }
        alarm.set(link.deadline()) { happened { link.tick(loop.now) } }
    }

    private fun happened(work: () -> Unit) {
        if (over) return
        work()
        followUp()
        if (news.isNotEmpty()) onNews()
    }

    override fun opened(socket: Long) = happened { link.opened(loop.now, socket) }

    override fun binary(socket: Long, data: ByteArray) = happened { link.binary(loop.now, socket, data) }

    override fun text(socket: Long, text: String) = happened { link.text(loop.now, socket, text) }

    override fun closed(socket: Long, code: Int?) = happened { link.closed(loop.now, socket, code) }

    override fun answered(id: Long, response: HttpResponse?) = happened { link.httpDone(loop.now, id, response) }

    internal companion object {
        fun String.authority() = substringAfter("://").substringBefore('/')

        /** Which address of this device leads to another one. Nothing is sent to find out. */
        fun wayTo(address: String): String? = try {
            val host = InetAddress.getByName(address.substringBeforeLast(':').trim('[', ']'))
            DatagramSocket().use {
                it.connect(InetSocketAddress(host, address.substringAfterLast(':').toInt()))
                it.localAddress.hostAddress?.substringBefore('%')
            }
        } catch (error: SocketException) {
            Log.error("there is no way to $address from here", error)
            null
        }
    }
}
