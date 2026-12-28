package sh.contrail.engine

import java.net.InetAddress
import java.net.Socket
import java.security.KeyStore
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedTrustManager
import okhttp3.OkHttpClient

/**
 * Which servers to believe.
 *
 * A server on the internet needs a certificate like any website. One at home cannot get such a
 * certificate and makes its own, so any is taken there. That gives nothing away: what passes
 * through the server is sealed between the two devices, and a false one can only refuse to work.
 */
object Trust {
    /** Whether a host is one that no certificate authority would vouch for. */
    fun isPrivate(host: String): Boolean {
        val name = host.trim('[', ']').lowercase()
        val numeric = ':' in name || name.all { it.isDigit() || it == '.' }
        if (!numeric) return '.' !in name || PRIVATE_ENDINGS.any(name::endsWith)
        val address = runCatching { InetAddress.getByName(name) }.getOrNull() ?: return false
        val bytes = address.address
        val carrier = bytes.size == 4 && bytes[0].toInt() == 100 && bytes[1].toInt() and 0xc0 == 64
        val unique = bytes.size == 16 && bytes[0].toInt() and 0xfe == 0xfc
        return address.isLoopbackAddress || address.isLinkLocalAddress || address.isSiteLocalAddress || carrier || unique
    }

    fun apply(builder: OkHttpClient.Builder): OkHttpClient.Builder {
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        factory.init(null as KeyStore?)
        val usual = factory.trustManagers.filterIsInstance<X509ExtendedTrustManager>().first()
        val manager = ByHost(usual)
        val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(manager), null) }
        val names = OkHttpClient().hostnameVerifier
        return builder
            .sslSocketFactory(context.socketFactory, manager)
            .hostnameVerifier { host, session -> isPrivate(host) || names.verify(host, session) }
    }

    private class ByHost(private val usual: X509ExtendedTrustManager) : X509ExtendedTrustManager() {
        override fun checkServerTrusted(chain: Array<X509Certificate>, kind: String, socket: Socket) {
            val host = (socket as? SSLSocket)?.handshakeSession?.peerHost
            if (host == null || !isPrivate(host)) usual.checkServerTrusted(chain, kind, socket)
        }

        override fun checkServerTrusted(chain: Array<X509Certificate>, kind: String, engine: SSLEngine) {
            if (engine.peerHost?.let(::isPrivate) != true) usual.checkServerTrusted(chain, kind, engine)
        }

        override fun checkServerTrusted(chain: Array<X509Certificate>, kind: String) = usual.checkServerTrusted(chain, kind)

        override fun checkClientTrusted(chain: Array<X509Certificate>, kind: String) = usual.checkClientTrusted(chain, kind)

        override fun checkClientTrusted(chain: Array<X509Certificate>, kind: String, socket: Socket) =
            usual.checkClientTrusted(chain, kind, socket)

        override fun checkClientTrusted(chain: Array<X509Certificate>, kind: String, engine: SSLEngine) =
            usual.checkClientTrusted(chain, kind, engine)

        override fun getAcceptedIssuers(): Array<X509Certificate> = usual.acceptedIssuers
    }

    private val PRIVATE_ENDINGS = listOf(".local", ".lan", ".home", ".internal", ".home.arpa")
}
