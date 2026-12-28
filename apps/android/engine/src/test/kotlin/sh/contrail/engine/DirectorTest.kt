package sh.contrail.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectorTest {
    private val director = Director()

    private fun live() {
        director.castStarted(0)
        director.pictureReady(10)
        director.screensShow(Shown.BLACK, 500)
        director.screensShow(Shown.CAST, 700)
    }

    @Test
    fun `a cast from start to end`() {
        director.castStarted(0)
        assertEquals(Phase.STARTING, director.phase)
        director.screensShow(Shown.BLACK, 520)
        assertFalse("there is no picture yet", director.videoOn)
        director.pictureReady(900)
        assertEquals(Phase.LIVE, director.phase)
        assertTrue(director.videoOn)
        director.screensShow(Shown.CAST, 1200)

        director.castEnded(5000)
        assertEquals(Phase.ENDING, director.phase)
        assertTrue("the video stays until it is black", director.videoOn)
        director.screensShow(Shown.BLACK, 5500)
        assertFalse(director.videoOn)
        assertEquals(Phase.HOME, director.phase)
        director.screensShow(Shown.HOME, 6000)
        assertNull(director.deadline)
    }

    @Test
    fun `a picture that comes while the screens still fade waits for the black`() {
        director.castStarted(0)
        director.pictureReady(100)
        assertFalse(director.videoOn)
        director.screensShow(Shown.BLACK, 520)
        assertTrue(director.videoOn)
    }

    @Test
    fun `sound alone stays on black`() {
        director.castStarted(0)
        director.screensShow(Shown.BLACK, 500)
        director.soundOnly(600)
        assertEquals(Phase.STARTING, director.phase)
        assertTrue(director.soundOnly)
        director.castEnded(9000)
        assertEquals(Phase.HOME, director.phase)
    }

    @Test
    fun `the next film passes through black`() {
        live()
        director.pictureGone(2000)
        assertEquals(Phase.ENDING, director.phase)
        director.screensShow(Shown.BLACK, 2500)
        assertEquals(Phase.STARTING, director.phase)
        director.pictureReady(3000)
        assertEquals(Phase.LIVE, director.phase)
    }

    @Test
    fun `screens that hang do not keep a cast off the display`() {
        director.castStarted(0)
        director.pictureReady(100)
        assertEquals(1600L, director.deadline)
        director.tick(1600)
        assertTrue(director.videoOn)
        assertEquals(Phase.LIVE, director.phase)
    }
}
