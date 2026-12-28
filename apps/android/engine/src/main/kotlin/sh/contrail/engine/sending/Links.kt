package sh.contrail.engine.sending

/** What was scanned, typed or shared. */
object Links {
    private val LINK = Regex("""(?:https?|contrail)://\S*?/?c/[a-z2-7]{20}\b[^\s<>"]*""", RegexOption.IGNORE_CASE)

    /** The link of a display somewhere in a text, if there is one. The engine checks the rest of it. */
    fun find(text: String): String? = LINK.find(text)?.value
}
