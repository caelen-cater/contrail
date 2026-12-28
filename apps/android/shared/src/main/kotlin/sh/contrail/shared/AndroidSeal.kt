package sh.contrail.shared

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import sh.contrail.engine.FileVault
import sh.contrail.engine.Log
import sh.contrail.engine.Seal

/**
 * The keys of this device and what it knows about others, out of the way of backups: a copy on another device would be
 * the same device twice.
 *
 * A device that is a display and casts to others has one for each, with keys of its own: to everyone else it is two.
 */
fun vault(context: Context, name: String = "contrail") = FileVault(File(context.noBackupFilesDir, name), AndroidSeal())

/** A key that never leaves the key store of the system. */
class AndroidSeal : Seal {
    override fun seal(bytes: ByteArray): ByteArray = patiently {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, key()) }
        cipher.iv + cipher.doFinal(bytes)
    }

    override fun open(sealed: ByteArray): ByteArray {
        if (sealed.size < NONCE + TAG) throw AEADBadTagException("only ${sealed.size} bytes are left of it")
        return patiently {
            val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG * 8, sealed, 0, NONCE)) }
            cipher.doFinal(sealed, NONCE, sealed.size - NONCE)
        }
    }

    /**
     * The key store is another program, and now and then it fails where a second try works. Taking that for damage would
     * make this device a stranger to everyone it knows.
     */
    private fun <T> patiently(work: () -> T): T {
        repeat(TRIES - 1) {
            try {
                return work()
            } catch (error: AEADBadTagException) {
                throw error
            } catch (error: Exception) {
                Log.error("the key store did not answer", error)
                Thread.sleep(300)
            }
        }
        return work()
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
        const val TAG = 16
        const val TRIES = 3
    }
}
