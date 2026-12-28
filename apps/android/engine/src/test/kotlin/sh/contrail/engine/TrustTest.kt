package sh.contrail.engine

import org.junit.Assert.assertEquals
import org.junit.Test

class TrustTest {
    @Test
    fun `only names that nobody vouches for are taken at their word`() {
        val private = listOf("192.168.1.5", "10.0.0.1", "172.20.1.1", "127.0.0.1", "169.254.3.4", "100.64.0.9", "[fe80::1]", "fd00::5", "localhost", "tv.local", "relay.lan", "NAS")
        val public = listOf("contrail.sh", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1", "local.example.org")
        assertEquals(private, (private + public).filter(Trust::isPrivate))
    }
}
