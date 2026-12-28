package sh.contrail.shared

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.net.Inet6Address
import java.net.InetAddress
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import sh.contrail.core.DiscoveredReceiver
import sh.contrail.core.readDiscovered
import sh.contrail.core.serviceType
import sh.contrail.engine.Log

/**
 * The displays that announce themselves on this network. It is a convenience: many networks keep devices apart, and a
 * code or a QR code works on those too. All calls come from the main thread. The system answers on one of its own.
 */
class Displays(context: Context) {
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val found = MutableStateFlow(emptyMap<String, DiscoveredReceiver>())

    /** By the name each one announces itself under. */
    val all: StateFlow<Map<String, DiscoveredReceiver>> = found.asStateFlow()

    @Volatile
    private var search: Search? = null

    fun start() {
        if (search != null) return
        val next = Search()
        search = next
        try {
            nsd.discoverServices(serviceType(), NsdManager.PROTOCOL_DNS_SD, next)
        } catch (error: RuntimeException) {
            Log.error("this network cannot be searched for displays", error)
            search = null
        }
    }

    fun stop() {
        search?.let {
            try {
                nsd.stopServiceDiscovery(it)
            } catch (_: IllegalArgumentException) {
                // The search had not begun.
            }
        }
        search = null
        found.value = emptyMap()
    }

    private inner class Search : NsdManager.DiscoveryListener {
        // Before Android 14 the system asks about one service at a time, and refuses a second question.
        private val waiting = ArrayDeque<NsdServiceInfo>()
        private var asking = false

        override fun onServiceFound(service: NsdServiceInfo) {
            waiting += service
            next()
        }

        override fun onServiceLost(service: NsdServiceInfo) {
            waiting.removeAll { it.serviceName == service.serviceName }
            found.update { it - service.serviceName }
        }

        @Suppress("DEPRECATION") // Its successor needs Android 14.
        private fun next() {
            if (asking || search !== this) return
            val service = waiting.removeFirstOrNull() ?: return
            asking = true
            nsd.resolveService(service, object : NsdManager.ResolveListener {
                override fun onServiceResolved(info: NsdServiceInfo) {
                    val address = info.host?.let { written(it, info.port) }
                    val txt = info.attributes.mapNotNull { (key, value) -> value?.let { key to String(it) } }.toMap()
                    readDiscovered(service.serviceName, txt, listOfNotNull(address))?.let { display ->
                        if (search === this@Search) found.update { it + (service.serviceName to display) }
                    }
                    done()
                }

                override fun onResolveFailed(info: NsdServiceInfo, error: Int) = done()

                private fun done() {
                    asking = false
                    next()
                }
            })
        }

        private fun written(host: InetAddress, port: Int): String {
            val address = host.hostAddress.orEmpty().substringBefore('%')
            return if (host is Inet6Address) "[$address]:$port" else "$address:$port"
        }

        override fun onStartDiscoveryFailed(type: String, error: Int) = Log.error("this network cannot be searched for displays: $error")
        override fun onStopDiscoveryFailed(type: String, error: Int) {}
        override fun onDiscoveryStarted(type: String) {}
        override fun onDiscoveryStopped(type: String) {}
    }
}
