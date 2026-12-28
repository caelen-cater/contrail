package sh.contrail.engine.sending

import java.net.HttpURLConnection
import java.net.URI
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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
import sh.contrail.core.MediaSource
import sh.contrail.core.PlaybackState
import sh.contrail.core.readDiscovered
import sh.contrail.core.readLink
import sh.contrail.engine.Bench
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

    private fun phone(name: String = "sam") = desk(folder.root.resolve(name).apply { mkdirs() }, "").also {
        desks += it
        it.start()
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
