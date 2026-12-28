package sh.contrail.shared

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.SocketException
import sh.contrail.core.Advertisement
import sh.contrail.core.serviceType
import sh.contrail.engine.Log
import sh.contrail.engine.ReceiverHost

/** The network this device is on: its addresses there, and what it tells others about itself. */
class Nearby(context: Context) : ReceiverHost.Network {
    private val nsd = context.getSystemService(NsdManager::class.java)
    private val networks = context.getSystemService(ConnectivityManager::class.java)
    private var announced: Announcement? = null
    private var wanted: Pair<Advertisement, Int>? = null

    override fun addresses(): List<String> = try {
        NetworkInterface.getNetworkInterfaces().asSequence()
            .filter { it.isUp && !it.isLoopback && !it.isVirtual && VIRTUAL.none(it.name::startsWith) }
            .flatMap { it.inetAddresses.asSequence() }
            .filterIsInstance<Inet4Address>()
            .filterNot { it.isLinkLocalAddress }
            .mapNotNull { it.hostAddress }
            .toList()
    } catch (_: SocketException) {
        emptyList()
    }

    @Synchronized
    override fun announce(advertisement: Advertisement, port: Int) {
        if (wanted == advertisement to port) return
        hide()
        wanted = advertisement to port
        val info = NsdServiceInfo().apply {
            serviceName = advertisement.instance
            serviceType = serviceType()
            setPort(port)
            for ((key, value) in advertisement.txt) setAttribute(key, value)
        }
        val next = Announcement()
        announced = next
        try {
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, next)
        } catch (error: RuntimeException) {
            // Codes and QR codes work without it.
            Log.error("this display cannot announce itself on the network", error)
            announced = null
        }
    }

    @Synchronized
    override fun hide() {
        wanted = null
        announced?.let {
            try {
                nsd.unregisterService(it)
            } catch (_: IllegalArgumentException) {
                // It never got as far as being announced.
            }
        }
        announced = null
    }

    /** Calls [changed] whenever there is another network, another address on it, or another one that the system prefers. */
    fun watch(changed: () -> Unit): AutoCloseable {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = changed()
            override fun onLost(network: Network) = changed()
            override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = changed()
        }
        val any = NetworkRequest.Builder().removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build()
        val preferred = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = changed()
        }
        networks.registerNetworkCallback(any, callback)
        networks.registerDefaultNetworkCallback(preferred)
        return AutoCloseable {
            networks.unregisterNetworkCallback(callback)
            networks.unregisterNetworkCallback(preferred)
        }
    }

    private class Announcement : NsdManager.RegistrationListener {
        override fun onServiceRegistered(info: NsdServiceInfo) = Log.info("announced on the network as ${info.serviceName}")
        override fun onRegistrationFailed(info: NsdServiceInfo, error: Int) = Log.error("this display cannot announce itself on the network: $error")
        override fun onServiceUnregistered(info: NsdServiceInfo) {}
        override fun onUnregistrationFailed(info: NsdServiceInfo, error: Int) {}
    }

    private companion object {
        /** Interfaces that others on the network cannot reach. */
        val VIRTUAL = listOf("dummy", "rmnet", "ccmni", "tun", "ppp", "p2p", "docker", "veth")
    }
}
