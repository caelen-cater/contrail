package sh.contrail.engine

import sh.contrail.core.DeviceKind

/** Everything the screens show, and nothing they have to work out. */
data class View(
    val name: String = "",
    val phase: Phase = Phase.HOME,
    val pairing: Pairing = Pairing(),
    val cast: Cast? = null,
    val approval: Approval? = null,
    val notice: Notice? = null,
    /** Whether the small code stands over the cast. */
    val code: Boolean = false,
    val weather: Weather? = null,
) {
    data class Pairing(
        /** The two groups of the code. */
        val code: List<String>? = null,
        /** Where to type it. */
        val site: String? = null,
        val url: String? = null,
        val qr: QrMatrix? = null,
        val problem: Problem? = Problem.CONNECTING,
    )

    enum class Problem { CONNECTING, OFFLINE, LOCKED }

    data class Cast(
        val by: String,
        val title: String?,
        val live: Boolean,
        /** There is no picture, so the screen says what is playing. */
        val soundOnly: Boolean,
        val paused: Boolean,
        val busy: Boolean,
        val position: Long,
        val duration: Long?,
        /** When [position] was right, on the clock of the loop. */
        val at: Long,
    )

    data class Approval(
        val id: Long,
        val name: String,
        val kind: DeviceKind,
        /** The number to type on the other device, when nobody has touched a button here yet. */
        val number: String?,
        /** On the clock of the loop. */
        val expiresAt: Long,
        val waiting: Int,
    )

    enum class Notice { PROTECTED, FORMAT, LOST, LOAD, COPY, REFUSED }
}
