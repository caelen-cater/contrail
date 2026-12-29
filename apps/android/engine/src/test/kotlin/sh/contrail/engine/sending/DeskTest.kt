package sh.contrail.engine.sending

import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import sh.contrail.core.DiscoveredReceiver
import sh.contrail.core.IceServer
import sh.contrail.core.MediaSource
import sh.contrail.core.PlaybackState
import sh.contrail.core.readDiscovered
import sh.contrail.core.readLink
import sh.contrail.engine.Bench
import sh.contrail.engine.FailureKind
import sh.contrail.engine.Phase
import sh.contrail.engine.Shown

/** The phone's way of sending against a display on the same computer, with no server between them. */
class DeskTest {
    @get:Rule
    val folder = TemporaryFolder()
    private lateinit var bench: Bench
    private val desks = mutableListOf<Desk>()

    @Before
    fun start() {
        bench = Bench(folder.newFolder(), relay = "")
        bench.host.start()
        bench.host.input()
    }

    @After
    fun stop() {
        desks.forEach { it.close() }
        desks.forEach { desk -> desk.loop.ask {} }
        bench.close()
    }

    private fun phone(name: String = "sam", media: MediaMaker? = null) = folder.root.resolve(name).apply { mkdirs() }.let { if (media == null) desk(it, "") else desk(it, "", media) }.also {
        desks += it
        it.start()
    }

    /** Media connections that come up at once, on a device whose addresses a test can take away. */
    private class PretendMedia : MediaMaker {
        val ours = CopyOnWriteArraySet(listOf("192.168.1.20", "10.40.0.7"))
        val made = CopyOnWriteArrayList<(MediaNews) -> Unit>()

        override fun live(feed: LiveFeed, servers: List<IceServer>, terms: MediaMaker.Terms, report: (MediaNews) -> Unit) = object : MediaConnection {
            init {
                made += report
                report(MediaNews.Offer("v=0\r\n"))
            }

            override fun answer(sdp: String) = report(MediaNews.Connected(true))
            override fun candidate(candidate: String, mid: String?, line: Int?) {}
            override fun hold(held: Boolean) {}
            override fun askForPath(tell: (relayed: Boolean) -> Unit) = tell(false)
            override fun close() {}
        }

        override fun files(servers: List<IceServer>, files: FileAnswers, report: (MediaNews) -> Unit) = throw IllegalStateException("there are no files here")
        override fun isOurs(address: String) = address in ours
        @Volatile var preferred = "192.168.1.20"
        override fun isPreferred(address: String) = address == preferred
    }

    @Test
    fun `a mirror gets a new connection when the network that it went over is gone, and only then`() {
        bench.player.mirrors = true
        val media = PretendMedia()
        val desk = phone(media = media)
        desk.open(link())
        desk.scene(Scene.READY)
        desk.show(Content.Live(Source.SCREEN, Filmed()))
        answer(true)
        desk.scene(Scene.MIRROR)
        assertEquals(listOf(1L), bench.player.offers)
        media.made.last()(MediaNews.Way("192.168.1.20"))
        // Another network comes up beside it, and then the media takes that one. Both are still there.
        desk.networkChanged()
        media.made.last()(MediaNews.Way("10.40.0.7"))
        Thread.sleep(2_000)
        assertEquals("nothing was wrong with it", 1, media.made.size)
        // The first one goes. The media goes on without it, but some displays talk to it still.
        media.ours -= "192.168.1.20"
        desk.networkChanged()
        val deadline = System.nanoTime() + 5_000_000_000
        while (bench.player.offers.size < 2 && System.nanoTime() < deadline) Thread.sleep(10)
        assertEquals(listOf(1L, 2L), bench.player.offers)
        // It says so of the old one again, which nobody needs any more.
        media.made.first()(MediaNews.Connected(false))
        desk.networkChanged()
        Thread.sleep(2_000)
        assertEquals("one is enough", 2, media.made.size)
        // The first one is back, and what stood in for it will go in half a minute.
        media.preferred = "10.40.0.7"
        media.made.last()(MediaNews.Way("10.40.0.7"))
        desk.settled()
        media.ours += "192.168.1.20"
        media.preferred = "192.168.1.20"
        desk.networkChanged()
        while (bench.player.offers.size < 3 && System.nanoTime() < deadline + 5_000_000_000) Thread.sleep(10)
        assertEquals(listOf(1L, 2L, 3L), bench.player.offers)
        assertEquals(Scene.MIRROR, desk.view.value.scene)
    }

    private fun Desk.until(what: String, fits: (SendView) -> Boolean): SendView = runBlocking {
        try {
            withTimeout(15_000) { view.first(fits) }
        } catch (error: Exception) {
            throw AssertionError("nothing shows $what. The last one: ${view.value}", error)
        }
    }

    private fun Desk.scene(scene: Scene) = until("$scene") { it.scene == scene }

    private fun link() = bench.until("a link") { it.pairing.url != null }.pairing.url!!

    private fun answer(allow: Boolean) {
        val prompt = bench.until("a prompt") { it.approval != null }.approval!!
        bench.host.answer(prompt.id, allow, remember = true)
    }

    private fun nearby(): DiscoveredReceiver {
        val addresses = readLink(link()).addresses
        val said = synchronized(bench.announced) { bench.announced.last() }
        return readDiscovered(said.instance, said.txt, addresses)!!
    }

    /** A way to the display that can be cut, and before that swallow what is sent. */
    private class Wire(private val to: Int) : AutoCloseable {
        private val server = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
        private val sockets = CopyOnWriteArrayList<Socket>()
        val port get() = server.localPort
        @Volatile var swallows = false

        init {
            thread(isDaemon = true) {
                while (!server.isClosed) {
                    val near = runCatching { server.accept() }.getOrNull() ?: break
                    val far = Socket(InetAddress.getLoopbackAddress(), to)
                    sockets += listOf(near, far)
                    pass(near, far)
                    pass(far, near)
                }
            }
        }

        private fun pass(from: Socket, into: Socket) = thread(isDaemon = true) {
            runCatching {
                val bytes = ByteArray(16 * 1024)
                while (true) {
                    val read = from.getInputStream().read(bytes)
                    if (read < 0) break
                    if (!swallows) into.getOutputStream().write(bytes, 0, read)
                }
            }
            from.close()
            into.close()
        }

        fun cut() {
            swallows = false
            sockets.forEach { it.close() }
            sockets.clear()
        }

        override fun close() {
            server.close()
            cut()
        }
    }

    @Test
    fun `an offer that got lost with the connection is made again`() {
        bench.player.mirrors = true
        val media = PretendMedia()
        val desk = phone(media = media)
        val port = readLink(link()).addresses.single().substringAfterLast(':')
        Wire(port.toInt()).use { wire ->
            desk.open(link().replace(":$port", ":${wire.port}"))
            desk.scene(Scene.READY)
            desk.show(Content.Live(Source.SCREEN, Filmed()))
            answer(true)
            desk.scene(Scene.MIRROR)
            media.made.last()(MediaNews.Way("192.168.1.20"))
            desk.settled()
            wire.swallows = true
            media.ours -= "192.168.1.20"
            desk.networkChanged()
            Thread.sleep(500)
            wire.cut()
            val began = System.nanoTime()
            while (bench.player.offers.size < 2 && System.nanoTime() - began < 15_000_000_000) Thread.sleep(10)
            assertTrue("no other offer came: ${bench.player.offers}, ${desk.view.value.failure}", bench.player.offers.size >= 2)
            assertTrue("it took ${(System.nanoTime() - began) / 1_000_000} ms", System.nanoTime() - began < 8_000_000_000)
            Thread.sleep(1_000)
            assertEquals(Scene.MIRROR, desk.view.value.scene)
        }
    }

    @Test
    fun `the code of a display on this network needs no server`() {
        val desk = phone()
        val display = nearby()
        desk.nearby(listOf(display))
        assertEquals("Bench" to false, desk.until("the display") { it.displays.isNotEmpty() }.displays.single().let { it.name to it.known })
        desk.code(bench.host.view.value.pairing.code!!.joinToString(""))
        val view = desk.until("the display behind the code") { it.scene == Scene.READY && it.found }
        assertEquals(bench.host.view.value.pairing.code, view.code)
        desk.home()
        desk.code("22 2222")
        assertEquals(Reason.NO_CONNECTION, desk.until("a word about the code") { it.codeFailure != null }.codeFailure?.reason)
    }

    private val film = Content.Link("http://127.0.0.1:9/film.mp4", "A film")

    private fun letIn(desk: Desk) {
        desk.open(link())
        desk.scene(Scene.READY)
        desk.until("the display") { it.found }
        assertNull("nobody is asked before anything is chosen", bench.host.view.value.approval)
        desk.show(film)
        desk.scene(Scene.APPROVE)
        answer(true)
        bench.until("black") { it.phase == Phase.STARTING }
        bench.host.screensShow(Shown.BLACK)
        desk.until("the film") { it.scene == Scene.REMOTE && it.playing?.state == PlaybackState.PLAYING }
    }

    @Test
    fun `a link is played, controlled and stopped, and the display is known the next time`() {
        val desk = phone()
        letIn(desk)
        val view = desk.view.value
        assertEquals("Bench" to true, view.display?.name to view.display?.known)
        assertEquals("A film" to true, view.playing?.title to view.playing?.ours)
        assertEquals("a link plays on by itself", false, view.showing?.needsUs)
        desk.paused(true)
        desk.until("the pause") { it.playing?.state == PlaybackState.PAUSED }
        desk.volume(level = 30)
        desk.until("the volume") { it.playing?.level == 30 }
        desk.stop()
        desk.scene(Scene.READY)

        desk.home()
        // A network that keeps what displays announce to itself. The code still says where this one is.
        desk.open(link())
        desk.until("the display behind the code, without a question") { it.scene == Scene.READY && it.modes != null }
        desk.home()
        // Without a server, a display is found by what it announces on the network.
        desk.nearby(listOf(nearby()))
        val known = desk.until("the display on the network") { it.scene == Scene.HOME && it.displays.any(Display::nearby) }.displays.single()
        assertEquals("Bench" to true, known.name to known.known)
        desk.display(known.id)
        desk.until("the display, without a question") { it.scene == Scene.READY && it.modes != null }
        desk.forget(known.id)
        desk.until("a stranger") { view -> view.displays.none { it.known } }
        runBlocking { withTimeout(15_000) { bench.host.devices.first { it.isEmpty() } } }
    }

    @Test
    fun `a new name reaches the display, and a display that is switched off says so`() {
        val name = AtomicReference("Sam's phone")
        val desk = desk(folder.root.resolve("named").apply { mkdirs() }, "", name = name::get).also {
            desks += it
            it.start()
        }
        letIn(desk)
        name.set("Sam's new phone")
        desk.settingsChanged()
        runBlocking { withTimeout(15_000) { bench.host.devices.first { all -> all.any { it.name == "Sam's new phone" } } } }

        bench.host.stop()
        val away = desk.until("the end of the connection") { !it.connected }
        assertEquals("it said goodbye", true, away.switchedOff)
        bench.host.start()
        assertEquals(false, desk.until("the display again") { it.connected }.switchedOff)
    }

    @Test
    fun `a file goes straight to a display on the network, and is gone when it is over`() {
        val bytes = ByteArray(300_000) { (it * 31).toByte() }
        val file = folder.newFile("Harbour.mp4").apply { writeBytes(bytes) }
        val desk = phone()
        letIn(desk)
        desk.show(Content.File(outgoing(file.path)))
        val view = desk.until("the file") { it.scene == Scene.REMOTE && it.playing?.title == "Harbour" }
        assertEquals(true, view.showing?.needsUs)
        val address = (bench.player.last!!.source as MediaSource.Url).url
        val part = (URI(address).toURL().openConnection() as HttpURLConnection).apply { setRequestProperty("Range", "bytes=1000-1999") }
        assertEquals(206, part.responseCode)
        assertArrayEquals(bytes.copyOfRange(1000, 2000), part.inputStream.readBytes())
        desk.stop()
        desk.scene(Scene.READY)
        assertTrue("the file is still there for anyone to fetch", runCatching { URI(address).toURL().readBytes() }.isFailure)
    }

    @Test
    fun `a file that the display never comes for goes another way`() {
        val file = folder.newFile("Harbour.mp4").apply { writeBytes(ByteArray(5000)) }
        val desk = phone()
        desk.open(link())
        desk.scene(Scene.READY)
        desk.show(Content.File(outgoing(file.path)))
        answer(allow = true)
        bench.until("the file") { it.cast != null }
        val deadline = System.nanoTime() + 15_000_000_000
        // The player of this display fetches nothing, as if there were no way from it to the phone.
        while (bench.player.last?.source !is MediaSource.File && System.nanoTime() < deadline) Thread.sleep(50)
        assertTrue("it is still told to fetch ${bench.player.last?.source}", bench.player.last?.source is MediaSource.File)
        // The next one does not wait to find that out again.
        val before = bench.player.last
        desk.show(Content.File(outgoing(file.path)))
        while (bench.player.last === before && System.nanoTime() < deadline + 5_000_000_000) Thread.sleep(20)
        assertTrue(bench.player.last !== before && bench.player.last?.source is MediaSource.File)
        desk.networkChanged()
        desk.show(film)
        desk.show(Content.File(outgoing(file.path)))
        desk.until("the file, straight across the other network") { (bench.player.last?.source as? MediaSource.Url)?.url?.contains("/f/") == true }
    }

    @Test
    fun `a file whose way to the display is lost goes on another way, from where it was`() {
        val file = folder.newFile("Harbour.mp4").apply { writeBytes(ByteArray(5000)) }
        val desk = phone()
        letIn(desk)
        desk.show(Content.File(outgoing(file.path)))
        desk.until("the file") { it.scene == Scene.REMOTE && it.playing?.title == "Harbour" && it.playing?.state == PlaybackState.PLAYING }
        desk.seek(30_000)
        desk.until("the jump") { (it.playing?.position ?: 0) >= 30_000 }
        bench.player.fail(FailureKind.LOAD)
        val deadline = System.nanoTime() + 10_000_000_000
        while (bench.player.last?.source !is MediaSource.File && System.nanoTime() < deadline) Thread.sleep(20)
        assertTrue("it is still told to fetch ${bench.player.last?.source}", bench.player.last?.source is MediaSource.File)
        assertTrue("it starts at ${bench.player.last?.startAt}", bench.player.last!!.startAt in 30_000..40_000)
    }

    @Test
    fun `whoever is showing something is asked about first`() {
        val sam = phone()
        letIn(sam)
        val ana = phone("ana")
        ana.open(link())
        ana.scene(Scene.READY)
        ana.show(Content.Link("http://127.0.0.1:9/other.mp4", "Another"))
        ana.scene(Scene.APPROVE)
        answer(true)
        assertEquals("A test", ana.scene(Scene.REPLACE).replace)
        assertEquals("A film", bench.host.view.value.cast?.title)
        ana.replace()
        ana.until("her film") { it.playing?.title == "Another" }
        sam.until("a word about it") { it.note == Note.REPLACED }
        // He sees whose it is now, so his next one needs no question.
        sam.until("hers") { it.scene == Scene.REMOTE && it.playing?.ours == false }
        sam.show(film)
        sam.until("his film") { it.playing?.title == "A film" && it.scene == Scene.REMOTE }
    }

    @Test
    fun `a no is a no, and the code is another one after it`() {
        val desk = phone()
        val link = link()
        desk.open(link)
        desk.scene(Scene.READY)
        desk.show(film)
        answer(false)
        assertEquals(Reason.DECLINED, desk.scene(Scene.TROUBLE).failure?.reason)
        desk.open(link)
        desk.until("that the code has changed") { it.failure?.reason == Reason.LINK_CHANGED }
    }

    @Test
    fun `changing one's mind takes the question off the display`() {
        val desk = phone()
        desk.open(link())
        desk.scene(Scene.READY)
        desk.choosing(Source.SCREEN)
        bench.until("a prompt while the phone still asks what to share") { it.approval != null }
        desk.choseNothing()
        desk.until("the choice") { it.scene != Scene.CHOOSING }
        val late = object : LiveFeed {
            @Volatile var closed = false
            override fun close() { closed = true }
        }
        desk.chosen(Content.Live(Source.SCREEN, late))
        desk.loop.ask {}
        assertTrue("a screen that nobody wants any more is still filmed", late.closed)
        desk.cancel()
        bench.until("no prompt") { it.approval == null }
        desk.scene(Scene.READY)
    }

    /** A screen that is being filmed, or would be. */
    private class Filmed : LiveFeed {
        @Volatile var closed = false
        override fun close() { closed = true }
    }

    private fun Desk.settled() = loop.ask {}

    @Test
    fun `a no while the system still asks leaves nothing running`() {
        val desk = phone()
        desk.open(link())
        desk.scene(Scene.READY)
        assertNull(desk.view.value.needed)
        desk.choosing(Source.SCREEN)
        assertEquals(Source.SCREEN, desk.scene(Scene.CHOOSING).needed)
        answer(false)
        assertEquals(Reason.DECLINED, desk.scene(Scene.TROUBLE).failure?.reason)
        // Now the person agrees on the phone, whose question was open all the time.
        val late = Filmed()
        desk.chosen(Content.Live(Source.SCREEN, late))
        desk.failed(Failure(Reason.SCREEN_FAILED))
        desk.settled()
        assertTrue("the screen is still filmed", late.closed)
        assertNull("the app is still kept going", desk.view.value.needed)
        assertEquals("what went wrong first is what people should read", Reason.DECLINED, desk.view.value.failure?.reason)
        assertTrue(runBlocking { withTimeout(5_000) { suspendCancellableCoroutine { go -> desk.afterwards { go.resumeWith(Result.success(desk.view.value.needed == null)) } } } })
    }

    @Test
    fun `stop before the display has said yes is a stop`() {
        val desk = phone()
        desk.open(link())
        desk.scene(Scene.READY)
        desk.choosing(Source.SCREEN)
        val screen = Filmed()
        desk.chosen(Content.Live(Source.SCREEN, screen))
        assertEquals(Source.SCREEN, desk.scene(Scene.APPROVE).needed)
        val prompt = bench.until("a prompt") { it.approval != null }.approval!!
        desk.stop()
        desk.settled()
        assertTrue("the screen is still filmed", screen.closed)
        assertNull(desk.view.value.needed)
        // Somebody at the display says yes a moment too late.
        bench.host.answer(prompt.id, allow = true, remember = true)
        bench.until("no prompt") { it.approval == null }
        assertNull(runBlocking { withTimeoutOrNull(1_500) { bench.host.view.first { it.cast != null } } })
        desk.scene(Scene.READY)
    }

    @Test
    fun `a file may take its time, and people go to a display meanwhile`() {
        val file = folder.newFile("Harbour.mp4").apply { writeBytes(ByteArray(5000)) }
        val desk = phone()
        var dropped = false
        val reading = Reading { dropped = true }
        desk.show(reading)
        assertNull("nothing is known about it yet", desk.until("the question where to") { it.scene == Scene.HOME && it.wish != null }.wish?.name)
        desk.named(reading, "Harbour.mp4")
        assertNull("no display needs it yet", desk.until("its name") { it.wish?.name == "Harbour.mp4" }.needed)
        // The system has no question here, so there is nothing that it could have said no to.
        desk.choseNothing()
        desk.open(link())
        assertEquals(Source.FILE, desk.scene(Scene.APPROVE).needed)
        answer(true)
        assertEquals(false, desk.scene(Scene.SENDING).wish?.chosen)
        desk.read(reading, outgoing(file.path))
        desk.until("the file") { it.scene == Scene.REMOTE && it.playing?.title == "Harbour" }
        assertEquals(false, dropped)
    }

    @Test
    fun `a file that nobody waits for any more is let go of`() {
        val file = folder.newFile("Harbour.mp4").apply { writeBytes(ByteArray(5000)) }
        var open = 0
        fun lent() = outgoing(file.path).let { OutgoingFile(it.name, it.size, it.mime, { open-- }, it.open) }.also { open++ }
        val desk = phone()
        var dropped = false
        val reading = Reading { dropped = true }
        desk.show(reading)
        desk.show(film)
        desk.read(reading, lent())
        desk.unreadable(reading, "it was not")
        desk.settled()
        assertTrue("it is still being read", dropped)
        assertEquals("A film" to 0, desk.view.value.wish?.name to open)
        assertNull(desk.view.value.failure)

        desk.home()
        letIn(desk)
        desk.show(Content.File(lent()))
        desk.until("the file") { it.scene == Scene.REMOTE && it.playing?.title == "Harbour" }
        desk.stop()
        desk.scene(Scene.READY)
        assertEquals("it can be shown again", 1, open)
        desk.again()
        desk.until("the file again") { it.scene == Scene.REMOTE && it.playing?.title == "Harbour" }
        desk.show(film)
        desk.until("the film") { it.playing?.title == "A film" && it.scene == Scene.REMOTE }
        desk.settled()
        assertEquals(0, open)
        desk.show(Content.File(lent()))
        desk.until("the file") { it.scene == Scene.REMOTE && it.playing?.title == "Harbour" }
        desk.home()
        desk.settled()
        assertEquals(0, open)
    }

    @Test
    fun `what is shared from another app waits for a display`() {
        val desk = phone()
        desk.show(film)
        val home = desk.until("the question where to") { it.scene == Scene.HOME && it.wish != null }
        assertEquals("A film", home.wish?.name)
        desk.open(link())
        desk.scene(Scene.APPROVE)
        answer(true)
        desk.until("the film") { it.scene == Scene.REMOTE }
    }

    @Test
    fun `a damaged link says so`() {
        val desk = phone()
        desk.open("https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh")
        assertEquals(Reason.BAD_LINK, desk.scene(Scene.TROUBLE).failure?.reason)
        desk.home()
        desk.scene(Scene.HOME)
    }

    @Test
    fun `an address is made whole and named`() {
        assertEquals(Content.Link("https://example.org/films/Big%20Buck_Bunny.mp4", "Big Buck Bunny"), Content.link("example.org/films/Big%20Buck_Bunny.mp4"))
        assertEquals("a", Content.link("  http://192.168.1.5:8000/a.mp4 ")?.title)
        assertEquals("example.org", Content.link("https://example.org/")?.title)
        assertEquals("https://localhost:8000/x.png", Content.link("localhost:8000/x.png")?.url)
        assertEquals("https://example.org/a%20b.mp4" to "a b", Content.link("https://example.org/a b.mp4")?.let { it.url to it.title })
        for (nonsense in listOf("", "hello", "file:///etc/passwd", "javascript:alert(1)", "ftp://a.b/c")) assertNull(nonsense, Content.link(nonsense))
    }

    @Test
    fun `a link is found in what people paste`() {
        val link = "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=AAECAwQFBgcICQoLDA0ODw"
        assertEquals(link, Links.find("Look: $link (scan it)"))
        assertEquals("contrail://c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=AAECAwQFBgcICQoLDA0ODw", Links.find("contrail://c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=AAECAwQFBgcICQoLDA0ODw"))
        assertNull(Links.find("https://example.org/c/not-a-display"))
    }
}
