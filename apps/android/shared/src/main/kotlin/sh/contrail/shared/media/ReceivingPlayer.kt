package sh.contrail.shared.media

import android.content.Context
import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient
import sh.contrail.core.IceServer
import sh.contrail.core.LoadOrder
import sh.contrail.core.RtcCandidate
import sh.contrail.core.RtcDescription
import sh.contrail.core.VolumeLevel
import sh.contrail.engine.ChannelFiles
import sh.contrail.engine.MediaEvent
import sh.contrail.engine.Player
import sh.contrail.engine.isImage
import sh.contrail.shared.Tidy

/** Something that is on the display, for [Picture] to put there. */
sealed interface OnScreen {
    data object Nothing : OnScreen
    class Film internal constructor(internal val film: sh.contrail.shared.media.Film) : OnScreen
    class Still internal constructor(internal val still: sh.contrail.shared.media.Still) : OnScreen
    class Mirror internal constructor(internal val mirror: sh.contrail.shared.media.Mirror) : OnScreen
}

/**
 * Plays whatever a cast brings: films and music with Media3, pictures by itself, and the live
 * screen of another device with WebRTC. All of it happens on the main thread, as Media3 wants it.
 */
class ReceivingPlayer(private val context: Context, private val client: OkHttpClient, private val abilities: Abilities) : Player {
    private val main = Handler(Looper.getMainLooper())
    private val showing = MutableStateFlow<OnScreen>(OnScreen.Nothing)
    val onScreen: StateFlow<OnScreen> = showing.asStateFlow()

    private var film: Film? = null
    private var still: Still? = null
    private var mirror: Mirror? = null

    /** What comes over the data channel of a file cast. The connection and the first file come in any order. */
    private var files: ChannelFiles? = null
    private var level = VolumeLevel(100, false)

    override fun load(order: LoadOrder, report: (MediaEvent) -> Unit) = act {
        film?.release()
        film = null
        still?.close()
        still = null
        val source = MediaOrigin.of(order.source, client, files(), report)
        if (order.isImage()) {
            val next = Still(source, abilities, report)
            still = next
            showing.value = OnScreen.Still(next)
        } else {
            val next = Film(context, source, order, level, report)
            film = next
            showing.value = OnScreen.Film(next)
        }
    }

    override fun play() = act { film?.play() }

    override fun pause() = act {
        film?.pause()
        mirror?.mute()
    }

    override fun seek(position: Long) = act { film?.seek(position) }

    override fun volume(volume: VolumeLevel) = act {
        level = volume
        film?.volume(volume)
        mirror?.volume(volume)
    }

    override fun offer(offer: RtcDescription, servers: List<IceServer>, report: (MediaEvent) -> Unit) = act {
        val current = mirror
        if (current != null && current.isFrom(offer.sdp)) return@act current.offer(offer)
        current?.close()
        val next = Mirror(context, servers, level, files().channel(), abilities, follows = current != null, report)
        mirror = next
        next.offer(offer)
        // A file comes over a connection too, but what is seen of it is a film.
        if (film == null && still == null) showing.value = OnScreen.Mirror(next)
    }

    override fun candidate(candidate: RtcCandidate) = act { mirror?.candidate(candidate) }

    override fun stop() = act {
        showing.value = OnScreen.Nothing
        film?.release()
        film = null
        still?.close()
        still = null
        mirror?.close()
        mirror = null
        files?.close()
        files = null
        Tidy.soon(context)
    }

    private fun files() = files ?: ChannelFiles().also { files = it }

    private fun act(work: () -> Unit) {
        main.post(work)
    }
}
