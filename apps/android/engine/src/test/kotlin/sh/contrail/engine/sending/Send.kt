package sh.contrail.engine.sending

import java.io.File
import java.io.FileInputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import sh.contrail.core.DeviceKind
import sh.contrail.core.IceServer
import sh.contrail.engine.FileVault
import sh.contrail.engine.Log
import sh.contrail.engine.Loop
import sh.contrail.engine.Seal
import sh.contrail.engine.Trust

/**
 * The phone's way of sending without the phone, for the end-to-end tests: `Send <folder for keys> <server>`. It takes
 * the commands and says the lines of `apps/desktop/crates/sender/examples/send.rs`, so `CONTRAIL_SEND` can name it.
 * It has no WebRTC, so it shares no screen, and files only with displays that fetch them.
 */
fun main(args: Array<String>) {
    val folder = File(args[0]).apply { mkdirs() }
    Log.sink = Log.Sink { _, line, error -> System.err.println(line + (error?.let { ": $it" } ?: "")) }
    val desk = desk(folder, args[1])
    desk.start()
    thread(isDaemon = true) { runBlocking { desk.view.collect { if (it.ready) println(Told.json(it, System.currentTimeMillis() - monotonic())) } } }
    while (true) {
        val line = readlnOrNull() ?: break
        if (line == "quit") break
        if (line == "share screen") desk.show(Content.Live(Source.SCREEN, object : LiveFeed { override fun close() {} }))
        else if (!Told.act(desk, line, ::outgoing)) System.err.println("not a command: $line")
    }
    desk.close()
    val gone = CountDownLatch(1)
    desk.loop.post { gone.countDown() }
    gone.await()
    Thread.sleep(300)
    System.exit(0)
}

internal fun monotonic() = System.nanoTime() / 1_000_000

internal fun desk(folder: File, relay: String, media: MediaMaker = NoMedia, name: () -> String = { "A test" }): Desk {
    val client = Trust.apply(OkHttpClient.Builder().connectTimeout(5, TimeUnit.SECONDS)).build()
    return Desk(Loop("sender", ::monotonic), FileVault(folder, NoSeal), client, media, ShelfServer()) {
        Desk.About(name(), relay, DeviceKind.Phone, "contrail-android/test")
    }
}

/** The keys lie open, for whoever wants to look at them. */
private object NoSeal : Seal {
    override fun seal(bytes: ByteArray) = bytes
    override fun open(sealed: ByteArray) = sealed
}

/** Fails as a device without WebRTC would. */
private object NoMedia : MediaMaker {
    private class None(report: (MediaNews) -> Unit) : MediaConnection {
        init {
            report(MediaNews.Failed(Failure(Reason.NO_ENCODER, "there is no WebRTC here")))
        }

        override fun answer(sdp: String) {}
        override fun candidate(candidate: String, mid: String?, line: Int?) {}
        override fun hold(held: Boolean) {}
        override fun askForPath(tell: (Boolean) -> Unit) {}
        override fun close() {}
    }

    override fun live(feed: LiveFeed, servers: List<IceServer>, terms: MediaMaker.Terms, report: (MediaNews) -> Unit): MediaConnection = None(report)
    override fun files(servers: List<IceServer>, files: FileAnswers, report: (MediaNews) -> Unit): MediaConnection = None(report)
}

internal fun outgoing(path: String): OutgoingFile {
    val file = File(path)
    return OutgoingFile(file.name, file.length(), Kinds.mime(file.name)) { offset -> FileInputStream(file).apply { channel.position(offset) } }
}
