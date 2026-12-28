package sh.contrail.engine

import java.io.File
import java.security.GeneralSecurityException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Turns every bit over, which is enough to see that something was sealed, and falls over what is too short as the one of the system does. */
internal object PretendSeal : Seal {
    override fun seal(bytes: ByteArray) = byteArrayOf(7) + turned(bytes)

    override fun open(sealed: ByteArray): ByteArray {
        require(sealed.isNotEmpty()) { "there is nothing in it" }
        if (sealed[0].toInt() != 7 || sealed.size < 5) throw GeneralSecurityException("damaged")
        return turned(sealed.copyOfRange(1, sealed.size))
    }

    private fun turned(bytes: ByteArray) = ByteArray(bytes.size) { bytes[it].toInt().inv().toByte() }
}

class VaultTest {
    @get:Rule
    val folder = TemporaryFolder()

    private fun vault() = FileVault(folder.root, PretendSeal)

    @Test
    fun `what is kept is there the next time, sealed where it is a secret`() {
        val identity = vault().identity
        vault().saveReceiverState(byteArrayOf(1, 2, 3))
        vault().saveDisplay("kitchen", "one of them".toByteArray())
        assertArrayEquals(identity, vault().identity)
        assertArrayEquals(byteArrayOf(1, 2, 3), vault().receiverState())
        assertEquals(listOf("one of them"), vault().displays().map(::String))
        assertFalse("one of them" in File(folder.root, "displays/kitchen").readText())
        vault().forgetDisplay("kitchen")
        assertTrue(vault().displays().isEmpty())
    }

    @Test
    fun `a display whose file is damaged is left out, and so is half of one`() {
        val vault = vault()
        vault.saveDisplay("kitchen", "the kitchen".toByteArray())
        vault.saveDisplay("office", "the office".toByteArray())
        vault.saveDisplay("cellar", "the cellar".toByteArray())
        File(folder.root, "displays/office").writeBytes(ByteArray(0))
        File(folder.root, "displays/cellar").writeBytes(byteArrayOf(7, 1))
        File(folder.root, "displays/hall$UNFINISHED").writeBytes(PretendSeal.seal("the hall".toByteArray()))
        assertEquals(listOf("the kitchen"), vault().displays().map(::String))
    }

    @Test
    fun `without its keys this is another device that nobody knows`() {
        for (damage in listOf(ByteArray(0), byteArrayOf(7), ByteArray(40))) {
            val vault = vault()
            val identity = vault.identity
            vault.saveReceiverState(byteArrayOf(1, 2, 3))
            vault.saveDisplay("kitchen", "the kitchen".toByteArray())
            File(folder.root, "identity").writeBytes(damage)
            val fresh = vault().identity
            assertEquals(identity.size, fresh.size)
            assertFalse(identity.contentEquals(fresh))
            assertNull(vault().receiverState())
            assertTrue(vault().displays().isEmpty())
            assertArrayEquals("it is kept", fresh, vault().identity)
        }
    }

    @Test
    fun `a key store that does not work at all is no reason to fall over`() {
        val broken = object : Seal {
            override fun seal(bytes: ByteArray): ByteArray = throw IllegalStateException("there is no key store")
            override fun open(sealed: ByteArray): ByteArray = throw IllegalStateException("there is no key store")
        }
        File(folder.root, "displays").mkdirs()
        File(folder.root, "displays/kitchen").writeBytes(ByteArray(50))
        val vault = FileVault(folder.root, broken)
        assertTrue(vault.identity.isNotEmpty())
        vault.saveDisplay("office", ByteArray(50))
        assertTrue(vault.displays().isEmpty())
    }
}
