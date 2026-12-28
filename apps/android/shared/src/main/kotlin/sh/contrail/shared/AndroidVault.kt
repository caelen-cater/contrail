package sh.contrail.shared

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import sh.contrail.core.newIdentity
import sh.contrail.engine.DisplayVault
import sh.contrail.engine.Log
import sh.contrail.engine.Vault

/**
 * The keys of this device, sealed with a key that the system never gives out, and the devices it
 * knows. All of it stays out of backups: a copy on another device would be the same device twice.
 *
 * A device that is a display and casts to others has one for each, with keys of its own: to everyone else it is two.
 */
class AndroidVault(context: Context, name: String = "contrail") : Vault, DisplayVault {
    private val folder = File(context.noBackupFilesDir, name).apply { mkdirs() }
    private val sealed = File(folder, "identity")
    private val devices = File(folder, "devices")
    private val pairings = File(folder, "displays").apply { mkdirs() }

    override val identity: ByteArray by lazy {
        val kept = if (sealed.exists()) open(sealed.readBytes()) else null
        kept ?: newIdentity().also {
            write(sealed, seal(it))
            // Without its keys this is another device, and the ones it knew do not know it.
            devices.delete()
        }
    }

    override fun receiverState(): ByteArray? = devices.takeIf(File::exists)?.readBytes()

    override fun saveReceiverState(state: ByteArray) = write(devices, state)

    override fun displays(): List<ByteArray> = pairings.listFiles().orEmpty().sortedByDescending(File::lastModified).mapNotNull { open(it.readBytes()) }

    override fun saveDisplay(id: String, pairing: ByteArray) = write(File(pairings, id), seal(pairing))

    override fun forgetDisplay(id: String) {
        File(pairings, id).delete()
    }

    private fun write(file: File, bytes: ByteArray) {
        val fresh = File(file.path + ".new")
        fresh.writeBytes(bytes)
        if (!fresh.renameTo(file)) Log.error("${file.name} could not be saved")
    }

    private fun seal(bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
        return cipher.iv + cipher.doFinal(bytes)
    }

    private fun open(bytes: ByteArray): ByteArray? = try {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, NONCE)) }
        cipher.doFinal(bytes, NONCE, bytes.size - NONCE)
    } catch (error: GeneralSecurityException) {
        Log.error("what was sealed on this device cannot be opened any more", error)
        null
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val STORE = "AndroidKeyStore"
        const val ALIAS = "contrail"
        const val CIPHER = "AES/GCM/NoPadding"
        const val NONCE = 12
    }
}
