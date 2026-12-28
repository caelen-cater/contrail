package sh.contrail.engine

import com.google.zxing.WriterException
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder

/** A QR code as squares, without the light edge around it. */
class QrMatrix private constructor(val size: Int, private val dark: BooleanArray) {
    fun isDark(x: Int, y: Int) = x in 0 until size && y in 0 until size && dark[y * size + x]

    /** Whether this square belongs to one of the three large marks that a camera looks for. */
    fun isMark(x: Int, y: Int) = (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7)

    override fun equals(other: Any?) = other is QrMatrix && size == other.size && dark.contentEquals(other.dark)

    override fun hashCode() = dark.contentHashCode()

    companion object {
        /** Level M survives glare and a bad angle, and still has large modules at this length. */
        fun of(text: String): QrMatrix? = try {
            val matrix = Encoder.encode(text, ErrorCorrectionLevel.M).matrix
            QrMatrix(matrix.width, BooleanArray(matrix.width * matrix.height) { matrix[it % matrix.width, it / matrix.width].toInt() == 1 })
        } catch (_: WriterException) {
            null
        }
    }
}
