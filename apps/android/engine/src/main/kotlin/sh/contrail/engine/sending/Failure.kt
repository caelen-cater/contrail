package sh.contrail.engine.sending

import sh.contrail.core.ByeReason
import sh.contrail.core.CastMode
import sh.contrail.core.CommandFailure
import sh.contrail.core.DenyReason
import sh.contrail.core.ErrorCode
import sh.contrail.core.LinkFailure

/** Why something did not work. The names are those of the web sender, where it can meet the same thing. */
enum class Reason {
    // Getting to a display.
    BAD_LINK, LINK_CHANGED, BAD_CODE, CODE_UNKNOWN, TOO_MANY_CODES, OFFLINE, NO_CONNECTION, RELAY_BUSY, TIMEOUT, FORGOTTEN, WRONG_DEVICE, CROWDED, OUT_OF_DATE,

    /** The display has no server, and is not on this network. */
    ELSEWHERE,

    // Being let in.
    DECLINED, NO_ANSWER, NOT_ALLOWED, TOO_MANY_NUMBERS, CODE_REPLACED, VISIT_OVER, SWITCHED_OFF,

    // Showing something.
    NOT_SUPPORTED, NOTHING_ON, LOAD_FAILED, FORMAT, PROTECTED, FILE_GONE, NO_PATH, CONNECTION_LOST,

    // This device.
    SCREEN_FAILED, CAMERA_BLOCKED, CAMERA_FAILED, NO_ENCODER, UNEXPECTED,
}

data class Failure(
    val reason: Reason,
    /** For the log. People read the text that belongs to the reason. */
    val detail: String = "",
    /** The site that was asked, when it is not the usual one. */
    val site: String? = null,
    /** Seconds. */
    val retryAfter: Long? = null,
    /** What the display cannot do. */
    val mode: CastMode? = null,
)

/** Why a link ended. [scanned] says whether it came from a QR code. */
internal fun LinkFailure.asFailure(scanned: Boolean): Failure {
    val reason = when (this) {
        is LinkFailure.BadCode -> if (scanned) Reason.LINK_CHANGED else Reason.BAD_CODE
        is LinkFailure.RateLimited -> return Failure(Reason.TOO_MANY_CODES, toString(), retryAfter = retryAfter)
        is LinkFailure.Unpaired -> Reason.FORGOTTEN
        is LinkFailure.Denied -> when (reason) {
            is DenyReason.Timeout -> Reason.NO_ANSWER
            is DenyReason.Policy -> Reason.NOT_ALLOWED
            is DenyReason.WrongNumber -> Reason.TOO_MANY_NUMBERS
            is DenyReason.Expired -> Reason.CODE_REPLACED
            else -> Reason.DECLINED
        }
        is LinkFailure.Offline -> Reason.OFFLINE
        is LinkFailure.Relay -> Reason.NO_CONNECTION
        is LinkFailure.Timeout -> Reason.TIMEOUT
        is LinkFailure.Busy -> Reason.CROWDED
        is LinkFailure.Unsupported -> Reason.OUT_OF_DATE
        is LinkFailure.Identity -> Reason.WRONG_DEVICE
        is LinkFailure.Closed -> when (reason) {
            is ByeReason.Expired -> Reason.VISIT_OVER
            is ByeReason.Forgotten -> Reason.FORGOTTEN
            else -> Reason.SWITCHED_OFF
        }
    }
    return Failure(reason, toString())
}

/** Why a command did not work. Nothing when the link has ended, which says why itself. */
internal fun CommandFailure.asFailure(): Failure? = when (this) {
    is CommandFailure.Refused -> code.asFailure(detail).copy(retryAfter = retryAfter)
    is CommandFailure.NoAnswer -> Failure(Reason.TIMEOUT, "no answer to a command")
    is CommandFailure.TooLong -> Failure(Reason.LOAD_FAILED, "the command is too long")
    is CommandFailure.LinkEnded -> null
}

internal fun ErrorCode.asFailure(detail: String) = Failure(
    when (this) {
        is ErrorCode.NotSupported -> Reason.NOT_SUPPORTED
        is ErrorCode.NoSession -> Reason.NOTHING_ON
        is ErrorCode.LoadFailed -> Reason.LOAD_FAILED
        is ErrorCode.Format -> Reason.FORMAT
        is ErrorCode.Drm -> Reason.PROTECTED
        is ErrorCode.RtcFailed -> Reason.NO_PATH
        else -> Reason.UNEXPECTED
    },
    detail,
)
