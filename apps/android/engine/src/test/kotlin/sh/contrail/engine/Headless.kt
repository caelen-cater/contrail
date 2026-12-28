package sh.contrail.engine

import java.io.File
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

/**
 * The receiver of the television app without its screens, for the conformance suite: `Headless <folder> <server>`.
 * It prints its link, lets everyone in, and says so.
 */
fun main(args: Array<String>) {
    val bench = Bench(File(args[0]).apply { mkdirs() }, args[1])
    bench.host.start()
    bench.host.input()
    runBlocking {
        launch {
            bench.host.view.map { it.pairing.url }.distinctUntilChanged().collect { if (it != null) println("LINK $it") }
        }
        launch {
            bench.host.view.map { it.approval }.distinctUntilChanged().collect { prompt ->
                if (prompt == null) return@collect
                println("letting ${prompt.name} in")
                bench.host.answer(prompt.id, allow = true, remember = true)
            }
        }
        // The screens of a television take half a second to go black and to come back.
        launch {
            bench.host.view.map { it.phase }.distinctUntilChanged().collect { bench.host.screensShow(it.wants) }
        }
    }
}
