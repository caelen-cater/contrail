package sh.contrail.phone.ui

/**
 * A code as it is typed (section 8.3 of the protocol), by the rules of the web sender.
 *
 * A code is a first half of two characters or more and a second half of exactly four, so `K74M9X` may be whole or may be
 * the start of `K74M9XQ`. A wrong guess costs the display one of the few it allows, so a code is only sent by itself
 * when nothing could follow, and otherwise waits for the button.
 */
data class TypedCode(
    /** What there is so far, in the alphabet of codes and without gaps. */
    val chars: String = "",
    /** After how many characters the person put a gap. Nothing when they did not. */
    val gap: Int? = null,
    /** The whole code came in one go, from the clipboard or a suggestion. */
    val whole: Boolean = false,
    /** The last thing typed that is never in a code. */
    val rejected: Rejected? = null,
) {
    /** What it is mistaken for. */
    enum class Rejected { O, I, OTHER }

    /** The two groups, split where the person did or where the code would be split if it ended here. */
    val groups: List<String>
        get() {
            val at = split ?: return listOf(chars)
            return listOf(chars.take(at), chars.drop(at))
        }

    private val split: Int?
        get() = when {
            gap != null && chars.length - gap <= SECRET -> gap
            chars.length <= 2 -> null
            else -> maxOf(2, chars.length - SECRET)
        }

    /** Whether nothing can follow, so that it may be sent without asking. [longest] is the length of the longest code that the server gives out. */
    fun isComplete(longest: Int?): Boolean = when {
        chars.length < SHORTEST -> false
        // The display shows the gap. Whoever typed it and then four more characters is at the end.
        gap != null && chars.length - gap == SECRET -> true
        whole && chars.length <= USUAL_LONGEST -> true
        else -> chars.length == (longest ?: USUAL_LONGEST)
    }

    val isPossible get() = chars.length >= SHORTEST

    companion object {
        private const val ALPHABET = "23456789ACDEFGHJKMNPQRTVWXY"
        private val LOOKALIKES = mapOf('B' to '8', 'S' to '5', 'Z' to '2', 'U' to 'V')
        private const val SECRET = 4
        private const val SHORTEST = 6

        /** Of a server with up to a quarter of a million displays, for servers that do not say. */
        private const val USUAL_LONGEST = 8
        private const val LIMIT = 16

        /** Reads what is in the field after an edit, given what was in it [before]. */
        fun read(raw: String, before: TypedCode = TypedCode()): TypedCode {
            val chars = StringBuilder()
            var gap: Int? = null
            var rejected: Rejected? = null
            for (char in raw) {
                val upper = char.uppercaseChar()
                val letter = LOOKALIKES[upper] ?: upper
                when {
                    char.isWhitespace() || char == '.' || char == '_' || char.category == CharCategory.DASH_PUNCTUATION -> if (gap == null && chars.length >= 2) gap = chars.length
                    upper == '0' || upper == 'O' -> rejected = Rejected.O
                    upper == '1' || upper == 'I' || upper == 'L' -> rejected = Rejected.I
                    letter !in ALPHABET -> rejected = Rejected.OTHER
                    chars.length < LIMIT -> chars.append(letter)
                }
            }
            return TypedCode(
                chars.toString(),
                gap?.takeIf { it in 2..USUAL_LONGEST - SECRET },
                whole = chars.length - before.chars.length >= SHORTEST - 1 && chars.length >= SHORTEST,
                rejected,
            )
        }
    }
}

/** Why something that was typed is not there. */
fun words(rejected: TypedCode.Rejected): String = when (rejected) {
    TypedCode.Rejected.O -> "No code has an O or a 0 in it. It may be a Q or a D."
    TypedCode.Rejected.I -> "No code has a 1, an I or an L in it. It may be a 7, a T or a J."
    TypedCode.Rejected.OTHER -> "Codes only have letters and numbers in them."
}
