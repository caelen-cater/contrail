package sh.contrail.phone

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.time.LocalTime
import java.util.Locale
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.contrail.core.CastMode
import sh.contrail.core.DeviceKind
import sh.contrail.core.PlaybackState
import sh.contrail.engine.sending.Display
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.Playing
import sh.contrail.engine.sending.Reason
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.SendView
import sh.contrail.engine.sending.Source
import sh.contrail.engine.sending.Wish
import sh.contrail.phone.ui.Around
import sh.contrail.phone.ui.CodeReader
import sh.contrail.phone.ui.SOUND_BLOCKED
import sh.contrail.phone.ui.SOUND_UNBLOCK
import sh.contrail.phone.ui.TypedCode
import sh.contrail.phone.ui.clock
import sh.contrail.phone.ui.comeBack
import sh.contrail.phone.ui.explain
import sh.contrail.phone.ui.heading
import sh.contrail.phone.ui.notice
import sh.contrail.phone.ui.spokenTime

class WordsTest {
    private val around = Around("phone", LocalTime.of(16, 6), Locale.UK)
    private val tv = Display("a", "Kitchen TV", DeviceKind.Tv, known = true, nearby = true, half = null)
    private val view = SendView(ready = true, site = "contrail.sh", me = "Pixel 9", display = tv, found = true)

    @Test
    fun `the notification says nothing of what is not there yet`() {
        val file = view.copy(scene = Scene.APPROVE, wish = Wish(Source.FILE, "Harbour.mp4", chosen = true))
        assertEquals("Putting your file on Kitchen TV", notice(file))
        assertEquals("Nothing of yours is on Kitchen TV", notice(view))
        assertEquals("Getting “Harbour.heic” ready", heading(view.copy(scene = Scene.SENDING, wish = Wish(Source.FILE, "Harbour.heic", chosen = false)), around).first)
    }

    @Test
    fun `every reason and every card has words, and none that only we know`() {
        val said = Reason.entries.flatMap { reason ->
            listOf(view, view.copy(display = null)).flatMap { view ->
                val message = explain(Failure(reason, mode = CastMode.Mirror, retryAfter = 840), view, around)
                assertTrue("$reason leads nowhere", message.remedies.isNotEmpty())
                listOf(message.title, message.body) + message.remedies.map { it.second }
            }
        } + Scene.entries.filter { it != Scene.TROUBLE }.flatMap { scene ->
            val playing = Playing(PlaybackState.PLAYING, CastMode.Url, true, "Pixel 9", "Film", "video/mp4", 1000, 0, 0, live = false, seekable = true, level = 1, muted = false, hidden = null)
            heading(view.copy(scene = scene, replace = "Ana", playing = playing), around).let { (title, body) ->
                assertTrue("$scene has no heading", title.isNotEmpty())
                listOf(title, body)
            }
        } + notice(view) + SOUND_BLOCKED + SOUND_UNBLOCK + Source.entries.flatMap { source ->
            val waiting = view.copy(scene = Scene.SENDING, wish = Wish(source, null, chosen = false))
            listOf(notice(waiting), heading(waiting, around).first, heading(waiting, around).second)
        }
        for (words in said) {
            assertFalse(words, Regex("relay|peer|pairing|session|WebRTC|codec|undefined|null|—|–", RegexOption.IGNORE_CASE).containsMatchIn(words))
            assertFalse("$words speaks of somebody else's device", Regex("browser|page|computer|window|tab\\b", RegexOption.IGNORE_CASE).containsMatchIn(words.replace("pages with a video", "", ignoreCase = true)))
        }
    }

    @Test
    fun `what failed decides what to do about it`() {
        val failed = Failure(Reason.LOAD_FAILED)
        assertTrue(explain(failed, view.copy(last = Source.LINK), around).body.contains("address"))
        assertTrue(explain(failed, view.copy(last = Source.FILE), around).body.contains("file"))
    }

    @Test
    fun `times are written for a clock and for an ear`() {
        assertEquals("1:23", clock(83_000))
        assertEquals("0:01:23", clock(83_000, of = 3_600_000))
        assertEquals("1 minute 23 seconds", spokenTime(83_000))
        assertEquals("0 seconds", spokenTime(0))
        assertEquals("in 14 minutes, at about 16:20", comeBack(840, around))
        assertEquals("in 1 second", comeBack(1, around))
        assertEquals("in 3 hours, at about 19:06", comeBack(10_800, around))
    }

    @Test
    fun `a code is read as it is typed`() {
        fun typed(text: String) = text.indices.fold(TypedCode()) { code, i -> TypedCode.read(text.take(i + 1), code) }
        assertEquals(listOf("K7", "4M9X"), typed("k74m9x").groups)
        assertEquals(listOf("K74", "M9XQ"), typed("k74m9xq").groups)
        assertEquals("what people confuse is put right", "8526", typed("bsz6").chars)
        assertEquals(TypedCode.Rejected.O, typed("k0").rejected)
        assertEquals(TypedCode.Rejected.I, typed("kl").rejected)
        assertEquals("K7", typed("k7o").chars)
        // Six characters may be the start of seven, unless the server says that there are none that long.
        assertFalse(typed("k74m9x").isComplete(null))
        assertTrue(typed("k74m9x").isComplete(6))
        assertFalse(typed("k74m9").isComplete(6))
        // Whoever typed the gap and four more characters is at the end.
        assertTrue(typed("k7 4m9x").isComplete(null))
        assertTrue(typed("K7–4M9X").isComplete(null))
        assertTrue("pasted in one go", TypedCode.read("K7 4M9X").isComplete(null))
        assertEquals("the half that is known already", listOf("7Q", ""), TypedCode.read("7Q ").groups)
    }

    /** What a camera sees of a code: turned, small, uneven light, and noise. */
    private fun photo(text: String, side: Int, degrees: Double, dark: Int = 60, light: Int = 190): ByteArray {
        val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 4, EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M))
        val random = Random(7)
        val (c, s) = cos(Math.toRadians(degrees)) to sin(Math.toRadians(degrees))
        return ByteArray(WIDTH * HEIGHT) { at ->
            val x = (at % WIDTH - WIDTH * .55) / side
            val y = (at / WIDTH - HEIGHT * .45) / side
            val u = ((c * x + s * y + .5) * code.width).toInt()
            val v = ((-s * x + c * y + .5) * code.height).toInt()
            val on = u in 0 until code.width && v in 0 until code.height
            val value = if (on) (if (code[u, v]) dark else light) else 90
            (value * (.7 + .3 * (at % WIDTH) / WIDTH) + random.nextInt(-9, 10)).toInt().coerceIn(0, 255).toByte()
        }
    }

    @Test
    fun `the scanner reads the code of a display across a room`() {
        val link = "https://contrail.sh/c/mfrggzdfmztwq2lknnwg?r=contrail.sh#k=AAECAwQFBgcICQoLDA0ODw"
        for (side in listOf(150, 260, 700)) for (turn in listOf(0.0, 12.0, 90.0, 183.0)) {
            val reader = CodeReader()
            val picture = photo(link, side, turn)
            // The two ways to tell light from dark take turns, so two looks are enough.
            val read = (0..1).firstNotNullOfOrNull { reader.decode(picture, WIDTH, WIDTH, HEIGHT) }
            assertEquals("$side pixels, turned by $turn degrees", link, read)
        }
        assertNull(CodeReader().decode(ByteArray(WIDTH * HEIGHT) { 90 }, WIDTH, WIDTH, HEIGHT))
    }

    private companion object {
        const val WIDTH = 1280
        const val HEIGHT = 960
    }
}
