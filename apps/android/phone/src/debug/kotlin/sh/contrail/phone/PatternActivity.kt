package sh.contrail.phone

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import kotlin.math.PI
import kotlin.math.sin

/**
 * The time of this device in blocks of black and white, as `e2e/pages/pattern.html` draws it, to see how late a mirror
 * is. With `--ei tone 440` it also plays a tone of so many hertz.
 */
class PatternActivity : Activity() {
    private var tone: AudioTrack? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
        window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        setContentView(Pattern(this))
        tone = intent.getIntExtra("tone", 0).takeIf { it > 0 }?.let(::play)
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.decorView.windowInsetsController?.hide(WindowInsets.Type.systemBars())
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
    }

    override fun onDestroy() {
        tone?.release()
        super.onDestroy()
    }

    /** One second of it, over and over. */
    private fun play(hertz: Int): AudioTrack {
        val second = ShortArray(RATE) { (sin(2 * PI * hertz * it / RATE) * 12_000).toInt().toShort() }
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(RATE * 2).build()
        track.write(second, 0, RATE)
        track.setLoopPoints(0, RATE, -1)
        track.play()
        return track
    }

    private companion object {
        const val RATE = 48_000
    }

    private class Pattern(context: Context) : View(context) {
        private val paint = Paint()
        private var count = 0

        override fun onDraw(canvas: Canvas) {
            val time = System.currentTimeMillis() % 0x1000000
            canvas.scale(width / 1280f, height / 720f)
            canvas.drawColor(Color.GRAY)
            var check = 0L
            for (bit in 0 until 24) check = check xor (((time shr bit) and 1) shl (bit % 8))
            for (block in 0 until 32) {
                val on = if (block < 24) (time shr block) and 1 else (check shr (block - 24)) and 1
                paint.color = if (on == 1L) Color.WHITE else Color.BLACK
                val x = 80f + block % 16 * 70
                val y = 80f + block / 16 * 90
                canvas.drawRect(x, y, x + 70, y + 90, paint)
            }
            paint.color = Color.WHITE
            canvas.drawRect((count * 8 % 1280).toFloat(), 420f, (count * 8 % 1280 + 60).toFloat(), 660f, paint)
            count++
            postInvalidateOnAnimation()
        }
    }
}
