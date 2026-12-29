package sh.contrail.shared

import android.app.Application
import android.os.Looper
import android.view.View
import java.time.Duration
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import sh.contrail.shared.sky.Judge
import sh.contrail.shared.sky.SkyStage
import sh.contrail.shared.sky.Window

/** When the living sky comes out from behind the finished picture, and when it goes, with a page that a test speaks for. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class SkyStageTest {
    private val app = RuntimeEnvironment.getApplication()

    private inner class Page(val hear: (JSONObject) -> Unit, val gone: (String, String) -> Unit) : Window {
        override val view = View(app)
        val told = mutableListOf<JSONObject>()
        var closed = false
        val runs get() = told.lastOrNull { it.getString("do") == "run" }?.getBoolean("on")

        override fun tell(what: JSONObject) {
            told += what
        }

        override fun close() {
            closed = true
        }

        fun says(what: String, vararg more: Pair<String, Any>) = hear(JSONObject().put("what", what).apply { more.forEach { (name, value) -> put(name, value) } })

        /** The way that it goes on a device that can draw it. */
        fun comesUp(step: String = "good") {
            says("here", "card" to "A card")
            says("note", "step" to step, "cost" to 9)
            says("shown")
        }
    }

    private class Ruling(var never: String? = null, var notNow: String? = null) : Judge(RuntimeEnvironment.getApplication()) {
        var slow = 0
        override fun never() = never
        override fun notNow() = notNow
        override fun tooSlow() {
            slow++
        }
    }

    private val judge = Ruling()
    private val pages = mutableListOf<Page>()
    private lateinit var stage: SkyStage

    /** The screens of the app, which fade between the picture and the living sky and say when they have. */
    private fun fade() = if (stage.living.value) stage.uncovered() else stage.covered()

    private fun pass(seconds: Long) {
        for (i in 0 until seconds * 2) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500))
            // The pictures are mixed on another thread.
            Thread.sleep(2)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    /** Until the next page is opened, which is on some minute. */
    private fun page(number: Int): Page {
        for (i in 0 until 120) if (pages.size < number) pass(1)
        assertEquals(number, pages.size)
        return pages.last()
    }

    private fun waitForPicture() {
        for (i in 0 until 200) {
            shadowOf(Looper.getMainLooper()).idle()
            if (stage.picture.value != null) return
            Thread.sleep(25)
        }
        throw AssertionError("there is no picture")
    }

    @Before
    fun start() {
        SkyStage.forget()
        stage = SkyStage(app, false, judge) { hear, gone -> Page(hear, gone).also { pages += it } }
        stage.size(320, 180)
        stage.show(true)
        stage.front(true)
        waitForPicture()
        assertNotNull("the words know what they stand on", stage.look.value)
        assertTrue("nothing is opened in the first seconds", pages.isEmpty())
    }

    @After
    fun stop() = stage.close()

    @Test
    fun `it comes out once there is something to see, and a cast has all of its memory`() {
        pass(6)
        assertEquals(1, pages.size)
        assertEquals("the picture is in front of it", false, stage.living.value)
        pages[0].comesUp()
        assertTrue(stage.living.value)
        fade()
        assertNull("nobody sees the picture any more", stage.picture.value)
        stage.show(false)
        assertTrue(pages[0].closed)
        assertFalse(stage.living.value)
        // After the cast the picture is there at once, and the living sky a while later.
        stage.show(true)
        waitForPicture()
        pass(5)
        assertEquals(1, pages.size)
        pass(20)
        assertEquals(2, pages.size)
    }

    @Test
    fun `a card that is lost gets another try, and not a fourth`() {
        for (i in 0 until 3) {
            page(i + 1).comesUp()
            fade()
            pages[i].gone("lost", "its process crashed")
            assertFalse(stage.living.value)
            assertFalse("the picture comes first", pages[i].closed)
            waitForPicture()
            fade()
            assertTrue(pages[i].closed)
        }
        pass(200)
        assertEquals(3, pages.size)
        assertEquals("nobody says that it is slow", 0, judge.slow)
    }

    @Test
    fun `one that is too slow is remembered, and one that only manages the plainest step is not shown`() {
        pass(6)
        pages[0].says("here", "card" to "A card")
        pages[0].says("gone", "why" to "slow")
        assertTrue(pages[0].closed)
        assertEquals(1, judge.slow)
        assertNotNull(stage.picture.value)
        pass(200)
        assertEquals(1, pages.size)

        SkyStage.forget()
        page(2).comesUp(step = "least")
        assertFalse(stage.living.value)
        assertTrue(pages[1].closed)
        assertEquals("in other weather it may manage more", 1, judge.slow)
    }

    @Test
    fun `a page that says nothing, and one that never has anything to show, are given up`() {
        pass(6)
        pass(20)
        assertFalse(pages[0].closed)
        pass(10)
        assertTrue("an old WebView cannot read the page", pages[0].closed)

        SkyStage.forget()
        page(2).says("here", "card" to "A card")
        pass(60)
        assertFalse(pages[1].closed)
        pass(60)
        assertTrue(pages[1].closed)
    }

    @Test
    fun `it stands still under a question, and goes when that lasts`() {
        pass(6)
        pages[0].comesUp()
        fade()
        stage.still(true)
        assertEquals(false, pages[0].runs)
        pass(10)
        stage.still(false)
        assertEquals(true, pages[0].runs)
        pass(60)
        assertTrue(stage.living.value)
        stage.still(true)
        pass(50)
        assertFalse(stage.living.value)
        waitForPicture()
        fade()
        assertTrue(pages[0].closed)
        pass(90)
        assertEquals("not while it has to stand still", 1, pages.size)
        stage.still(false)
        pass(25)
        assertEquals(2, pages.size)
    }

    @Test
    fun `whoever uses the remote does not wait for a sky that is being tried`() {
        pass(6)
        stage.touched()
        assertTrue(pages[0].closed)
        assertNotNull(stage.picture.value)
        page(2).comesUp()
        fade()
        stage.touched()
        assertFalse("one that has come out can keep up", pages[1].closed)
    }

    @Test
    fun `a battery that is to be saved ends it, and it comes back later`() {
        pass(6)
        pages[0].comesUp()
        fade()
        judge.notNow = "the battery is being saved"
        pass(65)
        assertFalse(stage.living.value)
        waitForPicture()
        fade()
        assertTrue(pages[0].closed)
        judge.notNow = null
        pass(90)
        assertEquals(2, pages.size)
    }

    @Test
    fun `a device that is not made for it is never bothered`() {
        judge.never = "it has 1900 MB of memory"
        pass(200)
        assertTrue(pages.isEmpty())
        assertEquals("finished pictures, because it has 1900 MB of memory", stage.said.value)
    }

    @Test
    fun `an app that is not on the display keeps no page`() {
        pass(6)
        pages[0].comesUp()
        fade()
        stage.front(false)
        assertTrue(pages[0].closed)
        pass(200)
        assertEquals(1, pages.size)
        stage.front(true)
        waitForPicture()
        pass(25)
        assertEquals(2, pages.size)
    }
}
