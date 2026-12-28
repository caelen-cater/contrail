package sh.contrail.shared.media.sending

import android.content.Context
import android.net.ConnectivityManager
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import org.webrtc.EglBase
import org.webrtc.MirrorEncoders
import org.webrtc.PeerConnectionFactory
import org.webrtc.audio.JavaAudioDeviceModule
import sh.contrail.core.IceServer
import sh.contrail.engine.sending.FileAnswers
import sh.contrail.engine.sending.LiveFeed
import sh.contrail.engine.sending.MediaConnection
import sh.contrail.engine.sending.MediaMaker
import sh.contrail.engine.sending.MediaNews

/** Sends the screen, the camera and files of this device, with WebRTC. */
class SendingMedia(private val context: Context) : MediaMaker {
    /** What all connections share. Making it takes a moment, so it is made when the first one is needed. */
    internal val rtc by lazy { Rtc(context) }

    override fun live(feed: LiveFeed, servers: List<IceServer>, terms: MediaMaker.Terms, report: (MediaNews) -> Unit): MediaConnection =
        LivePeer(rtc, feed as VideoFeed, servers, terms, report)

    override fun files(servers: List<IceServer>, files: FileAnswers, report: (MediaNews) -> Unit): MediaConnection = FilePeer(rtc, files, servers, report)

    override fun isPreferred(address: String): Boolean {
        val networks = context.getSystemService(ConnectivityManager::class.java)
        val now = networks.getLinkProperties(networks.activeNetwork ?: return false) ?: return false
        return now.linkAddresses.any { it.address.hostAddress?.substringBefore('%') == address }
    }

    internal class Rtc(context: Context) {
        init {
            // Before anything else of WebRTC is touched: it loads the library that the rest calls.
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
        }

        val egl: EglBase = EglBase.create()
        val sound = PlaybackSound()
        val encoders = MirrorEncoders(egl.eglBaseContext)
        val factory: PeerConnectionFactory
        private val cleaner = ThreadPoolExecutor(0, 1, 10, TimeUnit.SECONDS, LinkedBlockingQueue())

        init {
            // The sound comes from [PlaybackSound] and not from the microphone, which stays off.
            val device = JavaAudioDeviceModule.builder(context)
                .setInputSampleRate(PlaybackSound.RATE)
                .setUseStereoInput(true)
                .setUseHardwareAcousticEchoCanceler(false)
                .setUseHardwareNoiseSuppressor(false)
                .setAudioBufferCallback(sound)
                .createAudioDeviceModule()
            device.setAudioRecordEnabled(false)
            factory = PeerConnectionFactory.builder().setAudioDeviceModule(device).setVideoEncoderFactory(encoders).createPeerConnectionFactory()
        }

        /** Taking things apart waits for the threads of WebRTC, so it happens on another one, in order. */
        fun later(work: () -> Unit) = cleaner.execute(work)
    }
}
