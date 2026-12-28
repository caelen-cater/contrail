package sh.contrail.sky

import kotlin.math.abs
import kotlin.math.cbrt
import kotlin.math.max
import kotlin.math.pow

/**
 * The colours of the sky, by the height of the sun, as `palette.js` of the receiver for Linux has them. Each entry is
 * a picture that was chosen by eye: five colours from the horizon to the top of the picture, the glow the sun leaves
 * on the horizon, and the light and the shade on low clouds and on what is far up. Everything in between is mixed in
 * OKLab, which takes blue to orange without passing through grey.
 */
internal class Colours private constructor(
    val sky: Array<DoubleArray>,
    val ground: DoubleArray,
    val glow: DoubleArray,
    val glowAmount: Double,
    val glowHeight: Double,
    val lowLit: DoubleArray,
    val lowShade: DoubleArray,
    val highLit: DoubleArray,
    val highShade: DoubleArray,
    val sun: DoubleArray,
    val stars: Double,
    val moonlight: Double,
    val daylight: Double,
    val dark: Double,
    val closed: Double,
) {
    private class Key(
        val at: Double,
        val sky: List<DoubleArray>,
        val ground: DoubleArray,
        val glow: DoubleArray,
        val glowAmount: Double,
        val glowHeight: Double,
        val lowLit: DoubleArray,
        val lowShade: DoubleArray,
        val highLit: DoubleArray,
        val highShade: DoubleArray,
        val sun: DoubleArray,
        val stars: Double,
    ) {
        fun towards(b: Key, t: Double) = Key(
            mix(at, b.at, t),
            sky.mapIndexed { i, c -> blend(c, b.sky[i], t) },
            blend(ground, b.ground, t),
            blend(glow, b.glow, t),
            mix(glowAmount, b.glowAmount, t),
            mix(glowHeight, b.glowHeight, t),
            blend(lowLit, b.lowLit, t),
            blend(lowShade, b.lowShade, t),
            blend(highLit, b.highLit, t),
            blend(highShade, b.highShade, t),
            blend(sun, b.sun, t),
            mix(stars, b.stars, t),
        )
    }

    companion object {
        private fun key(
            at: Double, sky: String, ground: Int, glow: Int, glowAmount: Double, glowHeight: Double,
            lowLit: Int, lowShade: Int, highLit: Int, highShade: Int, sun: Int, stars: Double,
        ) = Key(at, labs(sky), lab(ground), lab(glow), glowAmount, glowHeight, lab(lowLit), lab(lowShade), lab(highLit), lab(highShade), lab(sun), stars)

        private val KEYS = listOf(
            key(-18.0, "18264a 101c3c 0a132c 060b1e 030612", 0x060a16, 0x3a2c40, 0.0, 0.05, 0x141c36, 0x0a1024, 0x1a2240, 0x0e1530, 0x000000, 1.0),
            key(-12.0, "3f4266 20356a 122858 0a1a3e 060e26", 0x0b1022, 0xa8503c, 0.62, 0.05, 0x161f44, 0x0d1532, 0x2a3158, 0x161f44, 0x000000, 0.75),
            key(-8.0, "7c5868 465c94 234a8a 122c66 0a1844", 0x141428, 0xd05a38, 0.75, 0.06, 0x343760, 0x222c56, 0xa8586a, 0x252f5c, 0x000000, 0.3),
            key(-5.0, "c8744e 8e8eae 3f6aaa 1d4288 102862", 0x201a2e, 0xf7703a, 0.9, 0.085, 0xc8706c, 0x38446e, 0xf4866c, 0x3c467a, 0xff5a30, 0.06),
            key(-2.5, "e88448 b8948c 5c7cae 2a5096 193876", 0x2c2030, 0xff8440, 0.95, 0.1, 0xee8468, 0x454a78, 0xffa070, 0x5c608e, 0xff6c36, 0.0),
            key(0.0, "ee8c44 cc9e80 6c8cb8 365fa2 204484", 0x3e2c36, 0xff9440, 1.0, 0.12, 0xff9c5a, 0x544f7c, 0xffc890, 0x847e9e, 0xff9044, 0.0),
            key(3.0, "f0a252 d8b48e 7e9ec6 4272b0 285496", 0x5c464c, 0xffae54, 0.82, 0.14, 0xffd29c, 0x6c6a8e, 0xffe8c0, 0xaaa6c0, 0xffc474, 0.0),
            key(8.0, "f0d6a8 c6d2da 82b2dc 4489cc 2264b2", 0x8a8a90, 0xffdc9c, 0.5, 0.17, 0xfbe8c8, 0x7e86aa, 0xfff6e4, 0xd0d4e2, 0xffe2b0, 0.0),
            key(16.0, "e6e6dc b0cfe8 6eaee4 3888d8 1b62bc", 0xa0b0c0, 0xfff0d0, 0.26, 0.2, 0xfff7e6, 0x8a9abc, 0xfffbf2, 0xdce4f0, 0xffeec6, 0.0),
            key(35.0, "c8dff3 9ac5ee 5a9ee4 2a78d2 1356b6", 0x9cb4cc, 0xffffff, 0.1, 0.2, 0xffffff, 0x8ea4c6, 0xffffff, 0xe0e9f5, 0xfffaf0, 0.0),
        )

        /**
         * Under a closed sky, by day and by night: the same five heights, then the light on the sheet and its dark. By
         * day the light is what comes through where the sheet is thin. By night it is what a town throws up from below.
         */
        private class Grey(day: String, night: String) {
            val day = labs(day)
            val night = labs(night)
        }

        private val OVERCAST = Grey("c4c8cc adb3ba 979ea7 89919b 808893 dfe2e5 4b535f", "4a4246 37353f 282a38 1f2233 191d2e 6b5a52 12151f")
        private val DRIZZLE = Grey("c6cace b9bec4 a9b0b8 9ea6af 98a0aa d9dde0 858e99", "4c4548 3d3a42 2f3039 272a36 222633 5f524e 1a1d28")
        private val RAIN = Grey("7f868d 737a82 69717a 616973 5b636d 959ca4 454d58", "4a4144 3b373c 2b2a31 1f2029 191b25 5f514b 0e1018")
        private val STORM = Grey("757c82 616971 4e5761 404853 38404b c4c8c0 262d37", "2f2d34 24242c 1a1c25 14161f 10121b 5e5653 08090f")
        private val SNOW = Grey("d9d8d7 c9cacd b9bcc1 adb1b7 a6aab1 ebeae9 93989f", "625352 544a4d 464048 3d3a45 373541 7a6862 2a2934")
        private val FOG = Grey("bcc1c4 bdc2c5 bfc4c7 c2c6c9 c4c8cb d8dbdc 9ea4a9", "5a504d 564d4b 514948 4c4546 474143 5e534e 2c2a2e")
        private val MOONLIGHT = lab(0x8fa6d8)

        // How much of the hour still shows through a closed sky by day: warm at its ends.
        private val THROUGH = doubleArrayOf(0.22, 0.18, 0.1, 0.06, 0.05)
        private val TINTED = doubleArrayOf(1.0, 0.7, 0.25, 0.0, 0.0)

        fun of(sky: Sky): Colours {
            val key = at(sky.sunHeight)
            // The two ends of the day are not the same picture: a morning is clearer and rosier, an evening warmer.
            val low = 1 - smooth(5.0, 16.0, abs(sky.sunHeight))
            val (toA, toB) = if (sky.rising) 0.014 to -0.03 else 0.004 to 0.012
            fun tint(c: DoubleArray, k: Double = 1.0) = doubleArrayOf(c[0], c[1] + toA * low * k, c[2] + toB * low * k)
            val glow = tint(key.glow)
            val keyLowLit = tint(key.lowLit)
            val clear = key.sky.mapIndexed { i, c -> tint(c, TINTED[i]) }
            val daylight = smooth(-9.0, 6.0, sky.sunHeight)
            val dark = 1 - smooth(-16.0, -6.0, sky.sunHeight)
            // The moon lifts a clear night from navy to a blue that has light in it.
            val moonlight = dark * smooth(-2.0, 8.0, sky.moonHeight) * sky.moonLit
            val closed = max(sky.closed, sky.fog * 0.9)
            // Which closed sky it is: thin and flat in drizzle, heavy in rain, and each kind takes over from the ones before it.
            val kinds = listOf(
                DRIZZLE to smooth(0.1, 0.3, sky.rain) * (1 - smooth(0.4, 0.62, sky.rain)),
                RAIN to smooth(0.4, 0.62, sky.rain),
                STORM to sky.storm,
                SNOW to smooth(0.0, 0.35, sky.snow),
                FOG to sky.fog,
            )
            val grey = List(7) { i ->
                fun at(kind: Grey) = blend(kind.night[i], kind.day[i], daylight)
                val c = kinds.fold(at(OVERCAST)) { c, (kind, share) -> blend(c, at(kind), share) }
                // The heaviest rain is darker again, and a moon behind the sheet lifts all of it a little.
                blend(scale(c, 1 - 0.1 * smooth(0.7, 1.0, sky.rain) * (1 - sky.storm)), MOONLIGHT, moonlight * 0.07)
            }
            val stops = clear.mapIndexed { i, c ->
                val lit = blend(c, MOONLIGHT, moonlight * 0.06)
                lit[0] += moonlight * 0.02
                blend(lit, blend(grey[i], doubleArrayOf(grey[i][0], c[1], c[2]), THROUGH[i] * (1 - dark)), closed)
            }
            val overLit = blend(grey[5], doubleArrayOf(grey[5][0], keyLowLit[1], keyLowLit[2]), 0.15 * (1 - dark))
            // Under a closed sky the land is dark against the bright foot of the sheet, and fog is the colour of that foot.
            val land = blend(scale(grey[4], 0.7), blend(stops[0], overLit, 0.5), sky.fog * 0.9)
            return Colours(
                sky = Array(5) { shown(stops[it]) },
                ground = shown(blend(key.ground, land, closed)),
                glow = shown(glow),
                glowAmount = key.glowAmount * (1 - closed * 0.86),
                glowHeight = key.glowHeight,
                lowLit = shown(blend(blend(keyLowLit, MOONLIGHT, moonlight * 0.5), overLit, closed)),
                lowShade = shown(blend(blend(key.lowShade, MOONLIGHT, moonlight * 0.08), grey[6], closed)),
                highLit = shown(blend(tint(key.highLit), MOONLIGHT, moonlight * 0.35)),
                highShade = shown(key.highShade),
                sun = shown(tint(key.sun)),
                stars = key.stars,
                moonlight = moonlight,
                daylight = daylight,
                dark = dark,
                closed = closed,
            )
        }

        private fun at(height: Double): Key {
            val next = KEYS.indexOfFirst { it.at >= height }
            if (next == 0) return KEYS.first()
            if (next < 0) return KEYS.last()
            val a = KEYS[next - 1]
            return a.towards(KEYS[next], (height - a.at) / (KEYS[next].at - a.at))
        }

        private fun labs(colours: String) = colours.split(' ').map { lab(it.toInt(16)) }

        private fun lab(rgb: Int): DoubleArray {
            fun linear(shift: Int): Double {
                val v = (rgb shr shift and 0xff) / 255.0
                return if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
            }
            val r = linear(16)
            val g = linear(8)
            val b = linear(0)
            val l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
            val m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
            val s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
            return doubleArrayOf(
                0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
                1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
                0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
            )
        }

        /** Back to what the display is sent: red, green and blue from 0 to 1. */
        private fun shown(c: DoubleArray): DoubleArray {
            val l = (c[0] + 0.3963377774 * c[1] + 0.2158037573 * c[2]).pow(3)
            val m = (c[0] - 0.1055613458 * c[1] - 0.0638541728 * c[2]).pow(3)
            val s = (c[0] - 0.0894841775 * c[1] - 1.291485548 * c[2]).pow(3)
            fun out(v: Double) = clamp(v).let { if (it <= 0.0031308) 12.92 * it else 1.055 * it.pow(1 / 2.4) - 0.055 }
            return doubleArrayOf(
                out(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
                out(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
                out(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
            )
        }

        private fun blend(a: DoubleArray, b: DoubleArray, t: Double) = doubleArrayOf(mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t))

        private fun scale(c: DoubleArray, k: Double) = doubleArrayOf(c[0] * k, c[1], c[2])
    }
}
