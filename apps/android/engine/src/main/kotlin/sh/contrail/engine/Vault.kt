package sh.contrail.engine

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
