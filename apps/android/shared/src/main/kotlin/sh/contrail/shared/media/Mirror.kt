package sh.contrail.shared.media

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoCodecInfo
import org.webrtc.VideoDecoder
import org.webrtc.VideoDecoderFactory
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import sh.contrail.core.IceServer
import sh.contrail.core.RtcCandidate
import sh.contrail.core.RtcDescription
import sh.contrail.core.VolumeLevel
import sh.contrail.core.fileChannelLabel
import sh.contrail.engine.ChannelFiles
import sh.contrail.engine.FailureKind
import sh.contrail.engine.Log
import sh.contrail.engine.MediaEvent

/**
 * The live screen of another device, or the data channel that its files come over: the side of a
 * WebRTC connection that answers and only receives (sections 12 and 13 of the protocol).
 */
internal class Mirror(
    context: Context,
    servers: List<IceServer>,
    private var level: VolumeLevel,
    private val files: ChannelFiles.Channel,
    abilities: Abilities,
    /** Whether it takes the place of a connection that this cast had before. */
    private val follows: Boolean,
    private val report: (MediaEvent) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val engine = Rtc.get(context, abilities)
    val eglContext: EglBase.Context get() = engine.egl.eglBaseContext

    private val shape = MutableStateFlow<Float?>(null)

    /** How many times as wide as high the picture is. */
    val aspect: StateFlow<Float?> = shape.asStateFlow()

    private val turned = MutableStateFlow(0)

    /** How often the picture has gone from upright to lying, or back. */
    val turns: StateFlow<Int> = turned.asStateFlow()

    /** Where the pictures go once there is a view for them, and its surface is ready. */
    @Volatile
    private var screen: VideoSink? = null

    /** The last picture that came too early for its view. When nothing moves on the other device, there is no other for a while. */
    private var missed: VideoFrame? = null
    private val sink = VideoSink { frame: VideoFrame ->
        if (over) return@VideoSink
        val aspect = frame.rotatedWidth / frame.rotatedHeight.toFloat()
        val before = shape.value
        if (before != null && before > 1 != aspect > 1) {
            // This one is for the next view already.
            screen = null
            turned.value++
        }
        if (before != aspect) shape.value = aspect
        val there = screen
        there?.onFrame(frame)
        // The decoder has only a few pictures of its own, and waits for each that is kept.
        keep(if (there == null) frame.buffer.toI420()?.let { VideoFrame(it, frame.rotation, frame.timestampNs) } else null)
    }

    private fun keep(frame: VideoFrame?) = synchronized(this) {
        missed?.release()
        missed = frame
        // The view may have become ready in the meantime.
        if (frame != null) screen?.onFrame(frame)
        if (over) forget()
    }

    private fun forget() = synchronized(this) {
        missed?.release()
        missed = null
    }

    /**
     * The surface of a view has got a size, and not always its last one: what was drawn for another is thrown away. So
     * it gets the picture that it has missed each time, until there is a newer one.
     */
    fun ready(view: VideoSink, turn: Int) = synchronized(this) {
        if (over || turn != turned.value) return@synchronized
        screen = view
        missed?.let(view::onFrame)
        Unit
    }

    fun gone(view: VideoSink) {
        if (screen === view) screen = null
    }

    private var generation = 0L
    private var session: String? = null
    private var described = false
    private val early = ArrayList<RtcCandidate>()
    private var sound: AudioTrack? = null
    private var muted = false
    private var wasUp = false

    @Volatile
    private var over = false

    private val connection: PeerConnection = checkNotNull(
        engine.factory.createPeerConnection(
            PeerConnection.RTCConfiguration(servers.map { server ->
                PeerConnection.IceServer.builder(server.urls)
                    .setUsername(server.username.orEmpty()).setPassword(server.credential.orEmpty())
                    .createIceServer()
            }).apply {
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
                audioJitterBufferFastAccelerate = true
            },
            Watcher(),
        ),
    ) { "no connection could be made" }

    /** Whether an offer comes from the connection that is open already, and only renews it. */
    fun isFrom(sdp: String) = session != null && session == sessionOf(sdp)

    fun offer(offer: RtcDescription) {
        generation = offer.generation
        session = sessionOf(offer.sdp)
        described = false
        val mine = offer.generation
        connection.setRemoteDescription(
            Then(mine) {
                described = true
                early.filter { it.generation == generation }.forEach(::add)
                early.clear()
                answer(mine)
            },
            SessionDescription(SessionDescription.Type.OFFER, offer.sdp),
        )
        if (!Regex("^m=video ", RegexOption.MULTILINE).containsMatchIn(offer.sdp) && "m=audio" in offer.sdp) report(MediaEvent.NoPicture)
    }

    private fun answer(generation: Long) = connection.createAnswer(
        object : Then(generation, {}) {
            override fun onCreateSuccess(description: SessionDescription) = onMain {
                connection.setLocalDescription(Then(generation) { report(MediaEvent.Answer(generation, description.description)) }, description)
            }
        },
        MediaConstraints(),
    )

    /** WebRTC answers on threads of its own. */
    private fun onMain(work: () -> Unit) {
        main.post { if (!over) work() }
    }

    fun candidate(candidate: RtcCandidate) {
        if (described && candidate.generation == generation) add(candidate) else early += candidate
    }

    private fun add(candidate: RtcCandidate) {
        // An empty one says that there are no more, which this side finds out by itself.
        if (candidate.candidate.isEmpty()) return
        connection.addIceCandidate(IceCandidate(candidate.sdpMid.orEmpty(), candidate.sdpMlineIndex ?: 0, candidate.candidate))
    }

    fun volume(volume: VolumeLevel) {
        level = volume
        sound?.setVolume(if (muted || volume.muted) 0.0 else volume.level / 100.0)
    }

    /** The last picture stays for a moment after the end. The sound does not. */
    fun mute() {
        muted = true
        volume(level)
    }

    /** The first picture is on the display. */
    fun shown() = onMain { report(MediaEvent.FirstFrame) }

    private fun connected() = onMain {
        wasUp = true
        report(MediaEvent.Connected(true))
        main.removeCallbacks(watch)
        main.postDelayed(watch, MEASURE_EVERY)
    }

    private val watch = Runnable(::measure)

    /** Says now and then how the mirror is doing, for whoever wonders why it lags. */
    private fun measure() {
        if (over) return
        connection.getStats { report ->
            val video = report.statsMap.values.firstOrNull { it.type == "inbound-rtp" && it.members["kind"] == "video" }?.members ?: return@getStats
            fun number(name: String) = (video[name] as? Number)?.toDouble() ?: 0.0
            val decoded = number("framesDecoded").coerceAtLeast(1.0)
            val waited = number("jitterBufferDelay") / number("jitterBufferEmittedCount").coerceAtLeast(1.0)
            Log.info(
                "mirror: %.0fx%.0f at %.0f, %s, %.0f ms from the first packet to the picture, of which %.0f ms waiting and %.0f ms decoding, %.0f of %.0f dropped, %.0f decoded, %.0f whole ones asked for".format(
                    Locale.ROOT, number("frameWidth"), number("frameHeight"), number("framesPerSecond"), video["decoderImplementation"] ?: "no decoder yet",
                    number("totalProcessingDelay") / decoded * 1000, waited * 1000, number("totalDecodeTime") / decoded * 1000, number("framesDropped"), number("framesReceived"),
                    number("framesDecoded"), number("pliCount") + number("firCount"),
                ),
            )
        }
        main.postDelayed(watch, MEASURE_EVERY)
    }

    fun close() {
        over = true
        screen = null
        forget()
        main.removeCallbacks(watch)
        // Taking a connection apart waits for its threads, and the main thread has better things to do.
        engine.later { connection.dispose() }
    }

    private inner class Watcher : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) = say(MediaEvent.Candidate(generation, candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex))

        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) say(MediaEvent.Candidate(generation, "", null, null))
        }

        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            Log.info("the media connection: $state")
            when (state) {
                PeerConnection.PeerConnectionState.CONNECTED -> connected()
                PeerConnection.PeerConnectionState.DISCONNECTED -> say(MediaEvent.Connected(false))
                // A sender whose connection has broken makes another, for which the engine waits. Only one that never found a way is the end.
                PeerConnection.PeerConnectionState.FAILED -> onMain {
                    report(if (wasUp || follows) MediaEvent.Connected(false) else MediaEvent.Failed(FailureKind.CONNECTION, "no path between the devices"))
                }
                else -> {}
            }
        }

        override fun onAddTrack(receiver: RtpReceiver, streams: Array<out MediaStream>) {
            when (val track = receiver.track()) {
                is VideoTrack -> track.addSink(sink)
                is AudioTrack -> {
                    sound = track
                    volume(level)
                }
            }
        }

        override fun onDataChannel(channel: DataChannel) {
            if (channel.label() != fileChannelLabel()) return
            channel.registerObserver(object : DataChannel.Observer {
                override fun onBufferedAmountChange(before: Long) {}

                override fun onStateChange() {
                    when (channel.state()) {
                        DataChannel.State.OPEN -> open()
                        DataChannel.State.CLOSED -> files.closed()
                        else -> {}
                    }
                }

                override fun onMessage(buffer: DataChannel.Buffer) {
                    val bytes = ByteArray(buffer.data.remaining()).also(buffer.data::get)
                    say(MediaEvent.Data)
                    files.message(bytes)
                }

                private fun open() = files.opened { channel.send(DataChannel.Buffer(ByteBuffer.wrap(it), true)) }
            })
            // It may have opened before anyone listened.
            if (channel.state() == DataChannel.State.OPEN) files.opened { channel.send(DataChannel.Buffer(ByteBuffer.wrap(it), true)) }
        }

        private fun say(event: MediaEvent) {
            if (!over) report(event)
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
        override fun onAddStream(stream: MediaStream) {}
        override fun onRemoveStream(stream: MediaStream) {}
        override fun onRenegotiationNeeded() {}
    }

    /** What to do when a description was taken, or refused. */
    private open inner class Then(private val generation: Long, private val done: () -> Unit) : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) {}
        override fun onSetSuccess() = onMain(done)
        override fun onCreateFailure(error: String?) = onMain { report(MediaEvent.Refused(generation, error.orEmpty())) }
        override fun onSetFailure(error: String?) = onMain { report(MediaEvent.Refused(generation, error.orEmpty())) }
    }

    internal companion object {
        private const val MEASURE_EVERY = 5_000L

        /**
         * Every connection has a number of its own in the line that begins with `o=`. Its certificate is no sign of it:
         * the page that sends has the same one for all connections to a display.
         */
        fun sessionOf(sdp: String) = Regex("""^o=\S+ (\S+) """, RegexOption.MULTILINE).find(sdp)?.groupValues?.get(1)
    }
}

/** What all connections of the app share. It is made for the first one, and stays. */
internal class Rtc private constructor(context: Context, abilities: Abilities) {
    val egl: EglBase = EglBase.create()
    val factory: PeerConnectionFactory
    private val cleaner = ThreadPoolExecutor(0, 1, 10, TimeUnit.SECONDS, LinkedBlockingQueue())

    init {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
        val sound = JavaAudioDeviceModule.builder(context)
            .setUseStereoOutput(true)
            .setUseLowLatency(true)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build(),
            )
            .createAudioDeviceModule()
        factory = PeerConnectionFactory.builder()
            // A mirror is of use only while it is close behind the hand that moves the mouse: every picture is shown as
            // soon as it is there, and none waits so that the next ones come more evenly.
            .setFieldTrials("WebRTC-ForcePlayoutDelay/min_ms:0,max_ms:200/")
            .setAudioDeviceModule(sound)
            .setVideoDecoderFactory(Decoders(DefaultVideoDecoderFactory(egl.eglBaseContext), abilities))
            .createPeerConnectionFactory()
    }

    fun later(work: () -> Unit) = cleaner.execute(work)

    /**
     * The decoders of the system, with the H.264 level that they are good for. WebRTC always says 3.1, which stops at
     * 720p with 30 pictures a second, and browsers keep to it.
     */
    private class Decoders(private val all: VideoDecoderFactory, private val abilities: Abilities) : VideoDecoderFactory {
        override fun createDecoder(info: VideoCodecInfo): VideoDecoder? = all.createDecoder(info)

        override fun getSupportedCodecs(): Array<VideoCodecInfo> {
            val best = abilities.video.firstOrNull { it.codec == "h264" }
            val level = when {
                best == null || best.width <= 1280 -> "1f"
                best.width <= 1920 -> "2a"
                else -> "33"
            }
            return all.supportedCodecs.map { codec ->
                val profile = codec.params["profile-level-id"]
                if (codec.name != "H264" || profile == null) codec
                else VideoCodecInfo(codec.name, codec.params + ("profile-level-id" to profile.dropLast(2) + level), codec.scalabilityModes)
            }.toTypedArray()
        }
    }

    companion object {
        private var made: Rtc? = null

        fun get(context: Context, abilities: Abilities): Rtc = made ?: Rtc(context.applicationContext, abilities).also { made = it }
    }
}
