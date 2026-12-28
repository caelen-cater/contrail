@file:Suppress("PackageDirectoryMismatch")

package org.webrtc

import android.media.MediaCodecInfo
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.media.MediaCrypto
import android.media.MediaFormat
import android.os.Build
import android.view.Surface
import sh.contrail.engine.Log

/**
 * What turns a screen or a camera into video: the H.264 encoder of this device, and VP8 in software for one that fails.
 *
 * WebRTC's own list leaves H.264 out on a device whose hardware it does not know, and every display has to be sent
 * H.264. It also leaves the encoder to wait for as many pictures as it likes. What it is built from is not public, so
 * this stands in its package.
 */
class MirrorEncoders(context: EglBase.Context) : VideoEncoderFactory {
    private val shared = context as? EglBase14.Context
    private val software = SoftwareVideoEncoderFactory()
    private val encoder: MediaCodecInfo? = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
        .filter { it.isEncoder && it.supportedTypes.any { type -> type.equals(H264, ignoreCase = true) } }
        .minByOrNull { if (it.isHardware()) 0 else 1 }

    init {
        Log.info("mirrors are encoded by ${encoder?.name ?: "nothing of this device's"}")
    }

    /** Whether this device can send what every display takes. */
    val canEncode get() = encoder != null

    override fun getSupportedCodecs(): Array<VideoCodecInfo> {
        // Level 4.2, which is 1080p with 60 pictures a second. WebRTC would say 3.1, and a display may believe it.
        val h264 = VideoCodecInfo("H264", mapOf("profile-level-id" to "42e02a", "level-asymmetry-allowed" to "1", "packetization-mode" to "1"), emptyList())
        return (listOfNotNull(h264.takeIf { canEncode }) + software.supportedCodecs.filter { it.name == "VP8" }).toTypedArray()
    }

    override fun createEncoder(info: VideoCodecInfo): VideoEncoder? {
        if (info.name != "H264") return software.createEncoder(info)
        val encoder = encoder ?: return null
        val able = encoder.getCapabilitiesForType(H264)
        return HardwareVideoEncoder(
            { name -> Hasty(MediaCodecWrapperFactoryImpl().createByCodecName(name), able) },
            encoder.name, VideoCodecMimeType.H264,
            MediaCodecUtils.selectColorFormat(MediaCodecUtils.TEXTURE_COLOR_FORMATS, able), MediaCodecUtils.selectColorFormat(MediaCodecUtils.ENCODER_COLOR_FORMATS, able),
            info.params, KEY_PICTURE_EVERY, 0, BaseBitrateAdjuster(), shared,
        )
    }

    /** An encoder that is told not to hold any picture back, and to keep to constrained baseline. */
    private class Hasty(private val codec: MediaCodecWrapper, private val able: MediaCodecInfo.CodecCapabilities) : MediaCodecWrapper by codec {
        override fun configure(format: MediaFormat, surface: Surface?, crypto: MediaCrypto?, flags: Int) {
            format.setInteger(MediaFormat.KEY_PRIORITY, 0)
            format.setInteger(MediaFormat.KEY_LATENCY, 1)
            for (profile in listOf(CodecProfileLevel.AVCProfileConstrainedBaseline, CodecProfileLevel.AVCProfileBaseline)) {
                val level = able.profileLevels.filter { it.profile == profile }.maxOfOrNull { it.level } ?: continue
                format.setInteger(MediaFormat.KEY_PROFILE, profile)
                format.setInteger(MediaFormat.KEY_LEVEL, minOf(level, CodecProfileLevel.AVCLevel42))
                break
            }
            codec.configure(format, surface, crypto, flags)
        }
    }

    private companion object {
        const val H264 = "video/avc"

        /** Seconds. A display asks for one when it needs one. */
        const val KEY_PICTURE_EVERY = 3600

        fun MediaCodecInfo.isHardware() = if (Build.VERSION.SDK_INT >= 29) isHardwareAccelerated else !name.startsWith("OMX.google.") && !name.startsWith("c2.android.")
    }
}
