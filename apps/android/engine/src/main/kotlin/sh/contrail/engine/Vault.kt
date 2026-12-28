package sh.contrail.engine

/** Where a device keeps its keys and what it knows about others. */
interface Vault {
    /** The keys of this device, made at the first launch. */
    val identity: ByteArray

    /** The devices that a receiver knows. They hold no secrets. */
    fun receiverState(): ByteArray?

    fun saveReceiverState(state: ByteArray)
}
