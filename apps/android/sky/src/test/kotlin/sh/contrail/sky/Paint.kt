package sh.contrail.sky

import java.awt.image.BufferedImage
import java.io.File
import java.time.Instant
import java.time.ZoneId
import javax.imageio.ImageIO

/** In pixels, such as `1080x2340` for a phone. */
private val SIZE = System.getProperty("size", "1920x1080").split('x').map(String::toInt)
private val WIDTH = SIZE[0]
private val HEIGHT = SIZE[1]

/** Paints the sky at several hours and in several kinds of weather: `Paint <folder> [name] [seconds]`, where the seconds choose the aircraft. */
fun main(args: Array<String>) {
    val folder = File(args[0]).apply { mkdirs() }
    val gl = MesaGl(WIDTH, HEIGHT)
    println("painted by ${gl.renderer}")
    val scene = Scene(gl, { System.nanoTime() / 1e6 }, System::currentTimeMillis)
    val moon = ImageIO.read(Stage.resource("moon.jpg").inputStream())
    scene.moon(moon.width, moon.height, pixels(moon))
    val fair = World.Report(2, 40, 14.0, 240.0)
    val moments = listOf(
        Triple("noon", 13.0, fair),
        Triple("evening", 18.5, fair),
        Triple("dusk", 19.2, fair),
        Triple("night", 22.5, fair),
        Triple("morning", 6.6, fair.copy(code = 1, cloud = 20)),
        Triple("rain", 15.0, World.Report(63, 100, 20.0, 240.0)),
        Triple("snow", 11.0, World.Report(73, 100, 9.0, 300.0)),
        Triple("fog", 8.5, World.Report(45, 100, 4.0, 240.0)),
        Triple("storm", 16.0, World.Report(95, 100, 40.0, 240.0)),
    )
    for ((name, hour, weather) in moments) {
        if (args.size > 1 && name != args[1]) continue
        scene.size(WIDTH, HEIGHT)
        scene.world(World(Instant.parse("2026-12-25T18:00:00Z").toEpochMilli(), ZoneId.of("America/Chicago"), 41.88, -87.63, weather, hour))
        scene.face(emptyList(), 0.525)
        val began = System.nanoTime()
        val look = scene.paintStill(args.getOrNull(2)?.toDouble() ?: 90.0)
        println("$name: ${(System.nanoTime() - began) / 1_000_000} ms, light ${"%.2f".format(look.light)}, sun ${"%.1f".format(look.sunHeight)}")
        ImageIO.write(picture(gl), "png", File(folder, listOfNotNull(name, args.getOrNull(2)).joinToString("-") + ".png"))
    }
}

private fun picture(gl: Gl): BufferedImage {
    val bytes = Stage.bytes(WIDTH * HEIGHT * 4)
    gl.bindFramebuffer(0)
    gl.read(WIDTH, HEIGHT, 0, bytes)
    val image = BufferedImage(WIDTH, HEIGHT, BufferedImage.TYPE_INT_RGB)
    for (y in 0 until HEIGHT) for (x in 0 until WIDTH) {
        val at = ((HEIGHT - 1 - y) * WIDTH + x) * 4
        image.setRGB(x, y, (bytes[at].toInt() and 255 shl 16) or (bytes[at + 1].toInt() and 255 shl 8) or (bytes[at + 2].toInt() and 255))
    }
    return image
}

private fun pixels(image: BufferedImage) = Stage.bytes(image.width * image.height * 4).also { bytes ->
    for (y in 0 until image.height) for (x in 0 until image.width) {
        val rgb = image.getRGB(x, y)
        bytes.put((rgb shr 16).toByte()).put((rgb shr 8).toByte()).put(rgb.toByte()).put(-1)
    }
    bytes.flip()
}
