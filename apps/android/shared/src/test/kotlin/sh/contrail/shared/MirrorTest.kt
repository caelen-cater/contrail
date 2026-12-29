package sh.contrail.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import sh.contrail.shared.media.Mirror

class MirrorTest {
    private fun offer(session: String, version: Int) = "v=0\r\no=- $session $version IN IP4 127.0.0.1\r\ns=-\r\na=fingerprint:sha-256 AB:CD\r\n"

    @Test
    fun `a new connection with the same certificate is a new connection`() {
        assertEquals("the same one, renewed", Mirror.sessionOf(offer("4611731400430051336", 2)), Mirror.sessionOf(offer("4611731400430051336", 3)))
        assertNotEquals("another one", Mirror.sessionOf(offer("4611731400430051336", 2)), Mirror.sessionOf(offer("877201", 2)))
    }
}
