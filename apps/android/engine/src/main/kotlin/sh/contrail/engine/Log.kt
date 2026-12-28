package sh.contrail.engine

/** Where the lines for a developer go. The app points it at the log of the system. */
object Log {
    fun interface Sink {
        fun write(problem: Boolean, line: String, error: Throwable?)
    }

    @Volatile
    var sink = Sink { problem, line, error ->
        (if (problem) System.err else System.out).println(line)
        error?.printStackTrace()
    }

    fun info(line: String) = sink.write(false, line, null)

    fun error(line: String, error: Throwable? = null) = sink.write(true, line, error)
}
