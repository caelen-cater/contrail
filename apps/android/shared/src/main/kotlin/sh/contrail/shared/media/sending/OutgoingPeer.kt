package sh.contrail.shared.media.sending

import android.os.Handler
import android.os.Looper
import org.webrtc.CandidatePairChangeEvent
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import sh.contrail.core.IceServer
import sh.contrail.engine.Log
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.MediaConnection
import sh.contrail.engine.sending.MediaNews
import sh.contrail.engine.sending.Reason

/** The side of a WebRTC connection that offers and only sends. One connection makes one offer. */
internal abstract class OutgoingPeer(protected val rtc: SendingMedia.Rtc, servers: List<IceServer>, private val tell: (MediaNews) -> Unit) : MediaConnection {
    protected val main = Handler(Looper.getMainLooper())

    @Volatile
    protected var over = false
        private set

    /** Candidates may be found before the offer has been passed on. They wait for it. */
    private val early = ArrayList<MediaNews.Candidate>()
    private var offered = false

    protected val connection: PeerConnection = checkNotNull(
        rtc.factory.createPeerConnection(
            PeerConnection.RTCConfiguration(servers.map { server ->
                PeerConnection.IceServer.builder(server.urls).setUsername(server.username.orEmpty()).setPassword(server.credential.orEmpty()).createIceServer()
            }).apply {
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
            },
            Watcher(),
        ),
    ) { "no connection could be made" }

    protected fun report(news: MediaNews) {
        if (!over) tell(news)
    }

    /** Offers what has been put on the connection. */
    protected fun offer() = connection.createOffer(
        object : Then("offer", {}) {
            override fun onCreateSuccess(description: SessionDescription) {
                if (over) return
                connection.setLocalDescription(Then("own offer") { said(description.description) }, description)
            }
        },
        MediaConstraints(),
    )

    private fun said(sdp: String) = synchronized(early) {
        report(MediaNews.Offer(sdp))
        offered = true
        early.forEach(::report)
        early.clear()
    }

    /** Changes the answer before it is read. */
    protected open fun adjust(sdp: String) = sdp

    override fun answer(sdp: String) {
        if (!over) connection.setRemoteDescription(Then("answer") {}, SessionDescription(SessionDescription.Type.ANSWER, adjust(sdp)))
    }

    override fun candidate(candidate: String, mid: String?, line: Int?) {
        if (!over) connection.addIceCandidate(IceCandidate(mid.orEmpty(), line ?: 0, candidate))
    }

    override fun askForPath(tell: (relayed: Boolean) -> Unit) {
        if (over) return tell(false)
        connection.getStats { report ->
            val all = report.statsMap
            val pair = all.values.firstOrNull { it.type == "transport" }?.members?.get("selectedCandidatePairId")
            val local = all[pair]?.members?.get("localCandidateId")
            tell(all[local]?.members?.get("candidateType") == "relay")
        }
    }

    protected open fun state(state: PeerConnection.PeerConnectionState) {}

    override fun close() {
        if (over) return
        over = true
        rtc.later {
            connection.dispose()
            released()
        }
    }

    /** The connection is gone, and with it everything that used what was on it. */
    protected open fun released() {}

    private inner class Watcher : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) = found(MediaNews.Candidate(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex))

        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) found(MediaNews.Candidate("", null, null))
        }

        private fun found(candidate: MediaNews.Candidate) = synchronized(early) {
            if (offered) report(candidate) else early += candidate
        }

        /** The address of ours that a candidate stands for is its own when it was found here, and else comes after `raddr`. */
        override fun onSelectedCandidatePairChanged(event: CandidatePairChangeEvent) {
            val words = event.local.sdp.split(' ')
            val from = if ("host" in words) words.getOrNull(4) else words.getOrNull(words.indexOf("raddr") + 1).takeIf { "raddr" in words }
            Log.info("the media goes out from an address of ${event.local.adapterType}, ${words.getOrNull(7)}, ${if (from == null) "without saying which" else "which it says"}: ${event.reason}")
            if (from != null && from.any(Char::isDigit) && !from.endsWith(".local")) report(MediaNews.Way(from))
        }

        override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
            Log.info("the media connection to the display: $state")
            when (state) {
                PeerConnection.PeerConnectionState.CONNECTED -> report(MediaNews.Connected(true))
                PeerConnection.PeerConnectionState.DISCONNECTED -> report(MediaNews.Connected(false))
                PeerConnection.PeerConnectionState.FAILED -> report(MediaNews.NoPath("no path between the devices"))
                else -> {}
            }
            if (!over) state(state)
        }

        override fun onDataChannel(channel: DataChannel) {}
        override fun onSignalingChange(state: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {}
        override fun onIceConnectionReceivingChange(receiving: Boolean) {}
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) {}
        override fun onAddStream(stream: MediaStream) {}
        override fun onRemoveStream(stream: MediaStream) {}
        override fun onRenegotiationNeeded() {}
    }

    private open inner class Then(private val what: String, private val done: () -> Unit) : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) {}
        override fun onSetSuccess() {
            if (!over) done()
        }

        override fun onCreateFailure(error: String?) = report(MediaNews.Failed(Failure(Reason.UNEXPECTED, "the $what: $error")))
        override fun onSetFailure(error: String?) = report(MediaNews.Failed(Failure(Reason.UNEXPECTED, "the $what: $error")))
    }
}
