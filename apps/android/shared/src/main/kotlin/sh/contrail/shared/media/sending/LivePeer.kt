package sh.contrail.shared.media.sending

import java.util.Locale
import org.webrtc.AudioTrack
import org.webrtc.MediaConstraints
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.RTCStats
import org.webrtc.RtpParameters
import org.webrtc.RtpTransceiver
import org.webrtc.VideoTrack
import sh.contrail.core.IceServer
import sh.contrail.engine.Log
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.MediaMaker
import sh.contrail.engine.sending.MediaNews
import sh.contrail.engine.sending.Reason

/** A mirror on its way: the picture of a feed, and the sound of this device if both sides have it. */
internal class LivePeer(
    rtc: SendingMedia.Rtc,
    private val feed: VideoFeed,
    servers: List<IceServer>,
    terms: MediaMaker.Terms,
    tell: (MediaNews) -> Unit,
) : OutgoingPeer(rtc, servers, tell) {
    private val picture: VideoTrack = rtc.factory.createVideoTrack("picture", feed.source)
    private val sound: AudioTrack?
    private val transceiver: RtpTransceiver
    private var held = terms.held

    init {
        val limit = terms.video.first { it.codec == "h264" }
        val size = feed.within(limit.width, limit.height, limit.fps)
        val sending = RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf("contrail"))
        transceiver = connection.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, sending)
        val codecs = rtc.factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs
        // H.264 first, which hardware encodes and every display takes.
        val taken = listOf("h264") + terms.video.map { it.codec }.filter { it != "h264" }
        transceiver.setCodecPreferences(taken.flatMap { name -> codecs.filter { it.name.equals(name, ignoreCase = true) } } + codecs.filter { it.name.equals("rtx", ignoreCase = true) })
        if (!held) transceiver.sender.setTrack(picture, false)
        fit(size.first * size.second, limit.fps)

        sound = if (terms.sound && feed.hasSound) {
            // It is music and films, and nobody speaks into it.
            val plain = MediaConstraints().apply {
                for (name in listOf("googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter")) mandatory += MediaConstraints.KeyValuePair(name, "false")
            }
            rtc.factory.createAudioTrack("sound", rtc.factory.createAudioSource(plain)).also {
                it.setEnabled(!held)
                connection.addTransceiver(it, sending)
            }
        } else {
            null
        }
        // It would begin at 300 kbit/s, which makes the first seconds a blur.
        connection.setBitrate(null, START_KBPS * 1000, TOP_KBPS * 1000)
        if (rtc.encoders.canEncode) offer() else report(MediaNews.Failed(Failure(Reason.NO_ENCODER, "there is no H.264 encoder")))
    }

    private fun fit(pixels: Int, fps: Int) {
        val parameters = transceiver.sender.parameters
        // Text has to stay sharp. A camera may get coarser before it stutters.
        parameters.degradationPreference = if (feed.isScreen) RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION else RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
        parameters.encodings.firstOrNull()?.apply {
            maxFramerate = fps
            maxBitrateBps = (pixels * .006).toInt().coerceIn(2500, TOP_KBPS) * 1000
        }
        if (!transceiver.sender.setParameters(parameters)) Log.error("the limits of the display could not be set")
    }

    override fun hold(held: Boolean) {
        if (over || held == this.held) return
        this.held = held
        transceiver.sender.setTrack(if (held) null else picture, false)
        sound?.setEnabled(!held)
        if (!held) feed.again()
    }

    /** Opus sends one channel at a low rate unless the other side asks for more. */
    override fun adjust(sdp: String): String {
        val payload = Regex("""^a=rtpmap:(\d+) opus/""", RegexOption.MULTILINE).find(sdp)?.groupValues?.get(1) ?: return sdp
        val more = "stereo=1;sprop-stereo=1;maxaveragebitrate=192000"
        val line = Regex("""^a=fmtp:$payload [^\r\n]*""", RegexOption.MULTILINE)
        return if (line.containsMatchIn(sdp)) sdp.replace(line) { "${it.value};$more" }
        else sdp.replace(Regex("""^a=rtpmap:$payload opus/[^\r\n]*""", RegexOption.MULTILINE)) { "${it.value}\r\na=fmtp:$payload $more" }
    }

    override fun state(state: PeerConnection.PeerConnectionState) {
        if (state != PeerConnection.PeerConnectionState.CONNECTED) return
        // The display shows what stands still too.
        feed.again()
        main.removeCallbacks(watch)
        main.postDelayed(watch, MEASURE_EVERY)
    }

    private val watch = Runnable(::measure)

    /** What the display said about the picture last, how much had been sent by then, and how often it has said nothing since. */
    private var heardAt = .0
    private var sentThen = .0
    private var quiet = 0

    /**
     * A display that gets the picture says so every few seconds. When it says nothing any more, there may still be a way
     * to it, but none back, and it could not ask for a picture that it has missed.
     */
    private fun listen(all: Collection<RTCStats>, sent: Double) {
        val said = all.firstOrNull { it.type == "remote-inbound-rtp" && it.members["kind"] == "video" }?.timestampUs ?: return
        quiet = if (held || said != heardAt || sent == sentThen) 0 else quiet + 1
        heardAt = said
        sentThen = sent
        if (quiet == QUIET) report(MediaNews.NoPath("the display says nothing about the picture any more"))
    }

    /** Says now and then how the mirror is doing, for whoever wonders why it lags. */
    private fun measure() {
        if (over) return
        connection.getStats { report ->
            val all = report.statsMap.values
            val video = all.firstOrNull { it.type == "outbound-rtp" && it.members["kind"] == "video" } ?: return@getStats
            listen(all, video.number("packetsSent"))
            val pair = all.firstOrNull { it.type == "candidate-pair" && it.members["nominated"] == true }
            Log.info(
                "sending: %.0fx%.0f at %.0f, %s, %.0f ms to encode, %.0f kbit/s, %.0f ms there and back, %.0f pictures so far, %.0f of them whole, %.0f whole ones asked for, %.0f of %.0f packets sent again".format(
                    Locale.ROOT, video.number("frameWidth"), video.number("frameHeight"), video.number("framesPerSecond"), video.members["encoderImplementation"] ?: "no encoder yet",
                    video.number("totalEncodeTime") / video.number("framesEncoded").coerceAtLeast(1.0) * 1000, video.number("targetBitrate") / 1000,
                    (pair?.number("currentRoundTripTime") ?: .0) * 1000,
                    video.number("framesEncoded"), video.number("keyFramesEncoded"), video.number("pliCount") + video.number("firCount"),
                    video.number("retransmittedPacketsSent"), video.number("packetsSent"),
                ),
            )
        }
        main.postDelayed(watch, MEASURE_EVERY)
    }

    private fun RTCStats.number(name: String) = (members[name] as? Number)?.toDouble() ?: .0

    override fun close() {
        main.removeCallbacks(watch)
        super.close()
    }

    override fun released() {
        picture.dispose()
        sound?.dispose()
    }

    private companion object {
        const val START_KBPS = 6_000
        const val TOP_KBPS = 20_000
        const val MEASURE_EVERY = 5_000L

        /** So many times in a row. Some displays say something only every seven seconds. */
        const val QUIET = 3
    }
}
