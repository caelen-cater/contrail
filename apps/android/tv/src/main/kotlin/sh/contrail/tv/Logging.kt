package sh.contrail.tv

import android.util.Log as SystemLog
import sh.contrail.engine.Log

internal fun logToSystem() {
    Log.sink = Log.Sink { problem, line, error ->
        if (problem) SystemLog.w("Contrail", line, error) else SystemLog.i("Contrail", line, error)
    }
}
