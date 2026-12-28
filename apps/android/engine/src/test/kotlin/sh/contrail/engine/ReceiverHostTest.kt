package sh.contrail.engine

import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import sh.contrail.core.Capabilities
import sh.contrail.core.CastMode
import sh.contrail.core.Command
import sh.contrail.core.DeviceKind
import sh.contrail.core.DeviceProfile
import sh.contrail.core.LinkPhase
import sh.contrail.core.LinkTarget
import sh.contrail.core.MediaRequest
import sh.contrail.core.MediaSource
import sh.contrail.core.PlaybackState
import sh.contrail.core.RtcDescription
import sh.contrail.core.SenderEvent
import sh.contrail.core.StoredPairing
import sh.contrail.core.newIdentity
import sh.contrail.core.newSessionId
import sh.contrail.core.readLink

/** A receiver and a sender, both with the real engine, over real sockets on this computer and without a server. */
class ReceiverHostTest {
    @get:Rule
    val folder = TemporaryFolder()
    private lateinit var bench: Bench
    private val client = OkHttpClient()

    @Before
    fun start() {
        bench = Bench(folder.root, relay = "")
        bench.host.start()
        bench.host.input()
    }

    @After
    fun stop() {
        bench.close()
        client.dispatcher.executorService.shutdown()
    }

    private inner class Phone(target: LinkTarget, identity: ByteArray = newIdentity()) {
        val events = LinkedBlockingQueue<SenderEvent>()
        val pairings = LinkedBlockingQueue<StoredPairing>()
        private val loop = Loop("sender") { System.nanoTime() / 1_000_000 }
        private lateinit var connection: SenderConnection

        init {
            loop.ask {
                connection = SenderConnection(
                    identity,
                    DeviceProfile("Ada's phone", DeviceKind.Phone, "test/1", Capabilities(modes = listOf(CastMode.Url))),
                    target, client, loop, onNews = ::hear,
                )
            }
        }

        private fun hear() {
            while (true) {
                when (val news = connection.poll() ?: break) {
                    is SenderConnection.News.Event -> events.put(news.event)
                    is SenderConnection.News.Paired -> pairings.put(news.pairing)
                    is SenderConnection.News.Forgotten -> {}
                }
            }
        }

        fun send(command: Command) = loop.post { connection.send(command) }
        fun disconnect() = loop.post { connection.disconnect() }

        inline fun <reified T : SenderEvent> next(what: String, fits: (T) -> Boolean = { true }): T {
            while (true) {
                val event = events.poll(10, TimeUnit.SECONDS) ?: throw AssertionError("the sender never heard of $what")
                if (event is T && fits(event)) return event
            }
        }

        fun ready() = next<SenderEvent.PhaseChanged>("being let in") { it.phase == LinkPhase.READY }
        fun status(what: String, state: PlaybackState) = next<SenderEvent.StatusChanged>(what) { it.status.state == state }.status
    }

    private fun allow(): View.Approval {
        val prompt = bench.until("a prompt") { it.approval != null }.approval!!
        bench.host.answer(prompt.id, allow = true, remember = true)
        return prompt
    }

    @Test
    fun `a phone is let in, casts, and is known the next time`() {
        val home = bench.until("a link") { it.pairing.url != null }
        assertEquals("a display without a server has nowhere to type a code", null, home.pairing.site)
        assertTrue(home.pairing.qr!!.size > 20)

        val identity = newIdentity()
        val phone = Phone(LinkTarget.Link(home.pairing.url!!), identity)
        val prompt = allow()
        assertEquals("Ada's phone", prompt.name)
        assertNull("a button was pressed here, so there is no number", prompt.number)
        phone.ready()
        val pairing = phone.pairings.poll(5, TimeUnit.SECONDS)!!

        val sid = newSessionId()
        phone.send(Command.OpenSession(sid, CastMode.Url))
        phone.send(Command.Load(MediaRequest(sid = sid, source = MediaSource.Url("http://127.0.0.1/film.mp4"), title = "A film")))
        bench.until("black") { it.phase == Phase.STARTING }
        bench.host.screensShow(Shown.BLACK)
        val live = bench.until("the film") { it.phase == Phase.LIVE }
        bench.host.screensShow(Shown.CAST)
        assertEquals("A film" to "Ada's phone", live.cast?.title to live.cast?.by)
        val playing = phone.status("the film", PlaybackState.PLAYING)
        assertEquals(60_000L, playing.media!!.duration)

        // Someone at the television pauses it with the remote.
        bench.host.togglePlay()
        phone.status("the pause", PlaybackState.PAUSED)
        // Some remotes have a key for each, and those do not take turns.
        bench.host.play(false)
        bench.host.play(true)
        bench.host.play(true)
        phone.status("the film again", PlaybackState.PLAYING)
        assertEquals(false, bench.host.view.value.cast?.paused)
        phone.send(Command.Stop())
        bench.until("the end") { it.phase == Phase.ENDING }
        val stops = bench.player.stops
        bench.host.screensShow(Shown.BLACK)
        val after = bench.until("home and a new code") { it.phase == Phase.HOME && it.pairing.url != home.pairing.url }
        assertNotEquals(home.pairing.url, after.pairing.url)
        assertEquals("the player lets go of the film once black covers it", stops + 1, bench.player.stops)
        phone.disconnect()

        // Without a server, a display is found by what it announces on the network.
        val again = Phone(LinkTarget.Paired(pairing.data, readLink(after.pairing.url!!).addresses), identity)
        again.ready()
        assertNull("nobody is asked twice", bench.host.view.value.approval)
        assertEquals(listOf("Ada's phone"), bench.host.devices.value.map { it.name })
        bench.host.forget(bench.host.devices.value.single().device)
        assertTrue(again.next<SenderEvent.Ended>("the goodbye").failure.toString().isNotEmpty())
    }

    @Test
    fun `a mirror takes the place of a film that is still on`() {
        val phone = Phone(LinkTarget.Link(bench.until("a link") { it.pairing.url != null }.pairing.url!!))
        allow()
        phone.ready()
        val film = newSessionId()
        phone.send(Command.OpenSession(film, CastMode.Url))
        phone.send(Command.Load(MediaRequest(sid = film, source = MediaSource.Url("http://127.0.0.1/film.mp4"))))
        bench.until("black") { it.phase == Phase.STARTING }
        bench.host.screensShow(Shown.BLACK)
        bench.until("the film") { it.phase == Phase.LIVE }
        bench.host.screensShow(Shown.CAST)

        val stops = bench.player.stops
        val mirror = newSessionId()
        phone.send(Command.OpenSession(mirror, CastMode.Mirror))
        phone.send(Command.OfferRtc(RtcDescription(mirror, 1, "v=0\r\n")))
        bench.until("the end of it") { it.phase == Phase.STARTING || it.phase == Phase.ENDING }
        // Otherwise the player would take the connection for one that brings a file, and show nothing of it.
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (bench.player.stopsBeforeOffer == null && System.nanoTime() < deadline) Thread.sleep(20)
        assertEquals("the player lets go of the film before the mirror comes", stops + 1, bench.player.stopsBeforeOffer)
    }

    @Test
    fun `nobody who was turned down gets anywhere`() {
        val link = bench.until("a link") { it.pairing.url != null }.pairing.url!!
        val phone = Phone(LinkTarget.Link(link))
        val prompt = bench.until("a prompt") { it.approval != null }.approval!!
        bench.host.answer(prompt.id, allow = false, remember = false)
        phone.next<SenderEvent.Ended>("the no")
        bench.until("no prompt and another link") { it.approval == null && it.pairing.url != link }
    }

    @Test
    fun `a display that nobody looks at takes nothing, and comes back as it was`() {
        val home = bench.until("a link") { it.pairing.url != null }
        val phone = Phone(LinkTarget.Link(home.pairing.url!!))
        allow()
        phone.ready()
        val addresses = readLink(home.pairing.url).addresses

        bench.host.stop()
        phone.next<SenderEvent.PhaseChanged>("the end of the connection") { it.phase == LinkPhase.RECONNECTING }
        bench.until("nothing to scan") { it.pairing.url == null && it.phase == Phase.HOME }
        // The phone is known, so a display that listened would let it in and play this without a question.
        val sid = newSessionId()
        phone.send(Command.OpenSession(sid, CastMode.Url))
        phone.send(Command.Load(MediaRequest(sid = sid, source = MediaSource.Url("http://127.0.0.1/film.mp4"), title = "A film")))
        Thread.sleep(3_000)
        assertNull(bench.host.view.value.cast)
        assertNull("the player was told to play it", bench.player.last)

        bench.host.start()
        val back = bench.until("a link again") { it.pairing.url != null }
        assertEquals("the same port, although the last connections have just been closed", addresses, readLink(back.pairing.url!!).addresses)
        phone.ready()
    }

    @Test
    fun `what was damaged by a power cut does not keep it from starting`() {
        for (damage in listOf(ByteArray(0), byteArrayOf(1, 2, 3))) {
            bench.close()
            File(folder.root, "devices").writeBytes(damage)
            bench = Bench(folder.root, relay = "")
            bench.host.start()
            bench.until("a link") { it.pairing.url != null }
        }
        bench.close()
        File(folder.root, "identity").writeBytes(ByteArray(0))
        bench = Bench(folder.root, relay = "")
        bench.host.start()
        bench.until("a link") { it.pairing.url != null }
    }

    @Test
    fun `it says who it is on the network`() {
        bench.until("a link") { it.pairing.url != null }
        val last = synchronized(bench.announced) { bench.announced.last() }
        assertEquals("Bench", last.instance)
        assertEquals("url,mirror,file", last.txt["c"])
    }
}
