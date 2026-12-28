package sh.contrail.phone

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager

/** The time of this device in blocks of black and white, as `e2e/pages/pattern.html` draws it, to see how late a mirror is. */
class PatternActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
        window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        setContentView(Pattern(this))
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.decorView.windowInsetsController?.hide(WindowInsets.Type.systemBars())
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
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
