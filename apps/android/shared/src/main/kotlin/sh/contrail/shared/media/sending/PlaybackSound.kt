package sh.contrail.shared.media.sending

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import androidx.annotation.RequiresApi
import java.nio.ByteBuffer
import org.webrtc.audio.JavaAudioDeviceModule
import sh.contrail.engine.Log

/**
 * What this device plays, for a mirror. Apps can keep their sound to themselves, and calls always do. WebRTC asks for
 * ten milliseconds at a time, on a thread of its own, and gets silence while there is nothing.
 */
internal class PlaybackSound : JavaAudioDeviceModule.AudioBufferCallback {
    @Volatile
    private var record: AudioRecord? = null

    /** Listens for as long as the projection lasts. Says whether it can: that takes the permission to record. */
    @RequiresApi(29)
    @SuppressLint("MissingPermission") // Without it the system says so below.
    fun open(projection: MediaProjection): Boolean {
        close()
        val what = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val format = AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
        return try {
            val next = AudioRecord.Builder().setAudioPlaybackCaptureConfig(what).setAudioFormat(format).setBufferSizeInBytes(RATE / 100 * BYTES * 4).build()
            next.startRecording()
            record = next
            true
        } catch (error: RuntimeException) {
            // No permission, or a system that does not let anyone hear it.
            Log.error("the sound of this device cannot be sent", error)
            false
        }
    }

    fun close() {
        val old = record ?: return
        record = null
        // The other thread may be in the middle of a read, which ends with this.
        old.release()
    }

    override fun onBuffer(buffer: ByteBuffer, audioFormat: Int, channels: Int, rate: Int, bytes: Int, time: Long): Long {
        val size = buffer.capacity()
        val record = record
        val read = if (record != null && rate == RATE && channels * 2 == BYTES) {
            buffer.clear()
            runCatching { record.read(buffer, size) }.getOrDefault(-1)
        } else {
            -1
        }
        if (read < size) {
            if (read <= 0) Thread.sleep(10)
            buffer.clear()
            buffer.position(read.coerceAtLeast(0))
            while (buffer.hasRemaining()) buffer.put(0)
            buffer.clear()
        }
        return time
    }

    companion object {
        const val RATE = 48_000

        /** Two channels with two bytes each. */
        private const val BYTES = 4
    }
}
