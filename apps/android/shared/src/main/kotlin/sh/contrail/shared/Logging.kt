package sh.contrail.shared

import android.util.Log as SystemLog
import sh.contrail.engine.Log

/** Lets the parts that know nothing of Android write to its log. */
fun logToSystem() {
    Log.sink = Log.Sink { problem, line, error ->
        if (problem) SystemLog.w("Contrail", line, error) else SystemLog.i("Contrail", line, error)
    }
}
