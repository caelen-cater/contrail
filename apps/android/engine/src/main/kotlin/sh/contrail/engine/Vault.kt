package sh.contrail.engine

import java.io.File
import java.io.IOException
import sh.contrail.core.newIdentity

/** Where a device keeps its keys and what it knows about others. */
interface Vault {
    /** The keys of this device, made at the first launch. */
    val identity: ByteArray

    /** The devices that a receiver knows. They hold no secrets. */
    fun receiverState(): ByteArray?

    fun saveReceiverState(state: ByteArray)
}

/** The same for a device that casts: its keys, and the displays that let it in without a code. */
interface DisplayVault {
    val identity: ByteArray

    /** The last one used comes first. */
    fun displays(): List<ByteArray>

    /** Keeps what belongs to a display, in place of what there was, and puts it first. */
    fun saveDisplay(id: String, pairing: ByteArray)

    fun forgetDisplay(id: String)
}

/** Seals what is kept, with a key that the system never gives out. Either call may throw whatever the system does. */
interface Seal {
    fun seal(bytes: ByteArray): ByteArray

    fun open(sealed: ByteArray): ByteArray
}

/**
 * Both kinds of vault in a [folder].
 *
 * Televisions are switched off at the wall, so any file here may be damaged one day. Then it counts as missing: a
 * display that asks for a new code is a nuisance, and an app that never starts again is broken.
 */
class FileVault(private val folder: File, private val seal: Seal) : Vault, DisplayVault {
    private val keys = File(folder, "identity")
    private val devices = File(folder, "devices")
    private val pairings = File(folder, "displays")

    override val identity: ByteArray by lazy {
        opened(keys) ?: newIdentity().also {
            save(keys) { seal.seal(it) }
            // Without its keys this is another device, and the ones it knew do not know it.
            devices.delete()
            pairings.deleteRecursively()
        }
    }

    override fun receiverState(): ByteArray? = read(devices)

    override fun saveReceiverState(state: ByteArray) = save(devices) { state }

    override fun displays(): List<ByteArray> =
        pairings.listFiles { file -> !file.name.endsWith(UNFINISHED) }.orEmpty().sortedByDescending(File::lastModified).mapNotNull(::opened)

    override fun saveDisplay(id: String, pairing: ByteArray) = save(File(pairings, id)) { seal.seal(pairing) }

    override fun forgetDisplay(id: String) {
        File(pairings, id).delete()
    }

    private fun read(file: File): ByteArray? = try {
        if (file.exists()) file.readBytes() else null
    } catch (error: IOException) {
        Log.error("${file.name} cannot be read", error)
        null
    }

    private fun opened(file: File): ByteArray? = try {
        read(file)?.let(seal::open)
    } catch (error: Exception) {
        Log.error("${file.name} was sealed here and cannot be opened any more", error)
        null
    }

    private fun save(file: File, bytes: () -> ByteArray) = try {
        replace(file, bytes())
    } catch (error: Exception) {
        Log.error("${file.name} could not be saved", error)
    }
}
