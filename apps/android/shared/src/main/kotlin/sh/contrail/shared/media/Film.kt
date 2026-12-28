package sh.contrail.shared.media

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.SurfaceView
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import java.io.IOException
import kotlin.concurrent.thread
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.contrail.core.LoadOrder
import sh.contrail.core.VolumeLevel
import sh.contrail.engine.FailureKind
import sh.contrail.engine.Log
import sh.contrail.engine.MediaEvent
import sh.contrail.engine.PlayState
import sh.contrail.engine.Progress

/** A film or a piece of music. It lives on the main thread. */
@OptIn(UnstableApi::class)
internal class Film(
    context: Context,
    private val origin: MediaOrigin,
    private val order: LoadOrder,
    volume: VolumeLevel,
    private val report: (MediaEvent) -> Unit,
) : Player.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val shape = MutableStateFlow<Float?>(null)

    /** How many times as wide as high the picture is. */
    val aspect: StateFlow<Float?> = shape.asStateFlow()

    private val player = ExoPlayer.Builder(context, DefaultRenderersFactory(context).setEnableDecoderFallback(true))
        .setMediaSourceFactory(DefaultMediaSourceFactory(origin.sources))
        .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
        .setHandleAudioBecomingNoisy(true)
        .build()
    private var started = false
    private var over = false
    private val beat = Runnable(::tick)

    init {
        player.addListener(this)
        volume(volume)
        player.playWhenReady = !order.paused
        way()?.let(::prepare) ?: sniff()
    }

    /**
     * An address says nothing about what is behind it, and a list of streams that is taken for a film does not play.
     * The first bytes tell.
     */
    private fun sniff() = thread(name = "contrail-sniff") {
        val head = try {
            origin.open().use { stream ->
                val bytes = ByteArray(1024)
                var have = 0
                while (have < bytes.size) {
                    val read = stream.read(bytes, have, bytes.size - have)
                    if (read < 0) break
                    have += read
                }
                String(bytes, 0, have, Charsets.ISO_8859_1)
            }
        } catch (_: IOException) {
            // The player will find the same, and knows better what to call it.
            ""
        }
        val found = when {
            head.trimStart('\u00ef', '\u00bb', '\u00bf').startsWith("#EXTM3U") -> Way.HLS
            "<MPD" in head -> Way.DASH
            else -> Way.FILE
        }
        main.post { if (!over) prepare(found) }
    }

    private fun prepare(way: Way) {
        player.setMediaItem(MediaItem.Builder().setUri(origin.uri).setMimeType(way.mime).build(), order.startAt)
        player.prepare()
        beat.run()
    }

    /** The two sorts of lists of streams, which are fetched in ways of their own, and everything else. */
    private enum class Way(val mime: String?) { HLS(MimeTypes.APPLICATION_M3U8), DASH(MimeTypes.APPLICATION_MPD), FILE(null) }

    /** Which one this is, as far as its type and its address say so. */
    private fun way(): Way? = when (order.mime?.lowercase()) {
        "application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "audio/x-mpegurl" -> Way.HLS
        "application/dash+xml" -> Way.DASH
        null, "application/octet-stream" -> when {
            Util.inferContentType(origin.uri) == C.CONTENT_TYPE_HLS -> Way.HLS
            Util.inferContentType(origin.uri) == C.CONTENT_TYPE_DASH -> Way.DASH
            origin.uri.scheme == MediaOrigin.FILE || MimeTypes.getMediaMimeType(origin.name) != null -> Way.FILE
            else -> null
        }
        else -> Way.FILE
    }

    fun show(view: SurfaceView) = player.setVideoSurfaceView(view)

    fun hide(view: SurfaceView) = player.clearVideoSurfaceView(view)

    fun play() {
        // At the end of a film "play" means once more.
        if (player.playbackState == Player.STATE_ENDED) player.seekToDefaultPosition()
        player.play()
    }

    fun pause() = player.pause()

    fun seek(position: Long) {
        player.seekTo(position)
        tell()
    }

    fun volume(volume: VolumeLevel) {
        player.volume = if (volume.muted) 0f else volume.level / 100f
    }

    fun release() {
        over = true
        main.removeCallbacks(beat)
        player.release()
    }

    private fun tick() {
        if (over) return
        if (started) tell()
        main.postDelayed(beat, 1_000)
    }

    private fun tell() {
        if (over || player.playerError != null) return
        val state = when (player.playbackState) {
            Player.STATE_READY -> if (player.playWhenReady) PlayState.PLAYING else PlayState.PAUSED
            // A film that was paused and then moved is still paused while it loads. As "buffering", the next press of the button would pause it again.
            Player.STATE_BUFFERING -> if (!started) PlayState.LOADING else if (player.playWhenReady) PlayState.BUFFERING else PlayState.PAUSED
            else -> return
        }
        report(
            MediaEvent.Playing(
                state,
                Progress(
                    position = player.currentPosition.coerceAtLeast(0),
                    duration = player.duration.takeIf { it != C.TIME_UNSET && !player.isCurrentMediaItemLive },
                    live = player.isCurrentMediaItemLive,
                    seekable = player.isCurrentMediaItemSeekable && !player.isCurrentMediaItemLive,
                ),
            ),
        )
    }

    override fun onPlaybackStateChanged(state: Int) {
        if (state == Player.STATE_READY) started = true
        if (state == Player.STATE_ENDED) report(MediaEvent.Ended) else tell()
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) Log.info("the system ${if (playWhenReady) "starts" else "pauses"} the film, reason $reason")
        tell()
    }

    override fun onRenderedFirstFrame() = report(MediaEvent.FirstFrame)

    override fun onVideoSizeChanged(size: VideoSize) {
        if (size.width > 0 && size.height > 0) shape.value = size.width * size.pixelWidthHeightRatio / size.height
    }

    override fun onTracksChanged(tracks: Tracks) {
        if (tracks.isEmpty) return
        if (tracks.isTypeSelected(C.TRACK_TYPE_VIDEO)) return
        // A film whose picture this device cannot decode is not a piece of music.
        if (tracks.containsType(C.TRACK_TYPE_VIDEO)) return failed(FailureKind.FORMAT, "no decoder for its picture")
        report(MediaEvent.NoPicture)
    }

    override fun onPlayerError(error: PlaybackException) = failed(
        when (error.errorCode) {
            in PlaybackException.ERROR_CODE_DRM_UNSPECIFIED..PlaybackException.ERROR_CODE_DRM_LICENSE_EXPIRED -> FailureKind.DRM
            in PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED..PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
            in PlaybackException.ERROR_CODE_DECODER_INIT_FAILED..PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            -> FailureKind.FORMAT
            else -> FailureKind.LOAD
        },
        "${error.errorCodeName}: ${error.cause?.message ?: error.message}",
    )

    private fun failed(kind: FailureKind, detail: String) {
        if (over) return
        player.stop()
        report(MediaEvent.Failed(kind, detail))
    }
}
