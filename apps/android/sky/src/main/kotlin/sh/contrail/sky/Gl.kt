package sh.contrail.sky

import java.nio.ByteBuffer
import java.nio.FloatBuffer

/**
 * The little of OpenGL ES 2 that the sky needs. Android has one of these, and so has the program that paints the sky
 * on a computer.
 */
interface Gl {
    /** What the graphics card calls itself. */
    val renderer: String

    /** Compiles and links. Its attributes get the numbers 0, 1, 2 and so on, in this order. Fails with an [IllegalStateException]. */
    fun program(name: String, vertex: String, fragment: String, attributes: List<String>): Int

    fun useProgram(program: Int)

    /** Where a number of a program goes, or -1 when it has no use for it. */
    fun uniform(program: Int, name: String): Int

    fun set(place: Int, value: Int)

    /** Sets a float or a vector of [size] floats, or as many of them as are in [values]. */
    fun set(place: Int, size: Int, values: FloatArray)

    fun texture(): Int

    fun bindTexture(unit: Int, texture: Int)

    /** Gives the texture of this unit its size, and four bytes for each pixel if there are any yet. */
    fun image(unit: Int, width: Int, height: Int, pixels: ByteBuffer?)

    /** How the texture of this unit is read. */
    fun reading(unit: Int, smooth: Boolean, repeating: Boolean)

    /** A target that paints into this texture. */
    fun framebuffer(texture: Int): Int

    /** 0 is the display. */
    fun bindFramebuffer(framebuffer: Int)

    fun viewport(width: Int, height: Int)

    /** Lets only these rows be painted, or all of them again. */
    fun rows(from: Int, count: Int, width: Int)

    fun allRows()

    fun buffer(): Int

    fun fill(buffer: Int, data: FloatBuffer)

    /** Lays out a buffer of corners: so many floats for each of the program's attributes, in their order. */
    fun corners(buffer: Int, sizes: IntArray)

    fun triangles(first: Int, count: Int)

    fun strip(first: Int, count: Int)

    /** Draws over what is there, with colours that are already multiplied by how solid they are. */
    fun blending(on: Boolean)

    /** Reads four bytes for each pixel, from the bottom row up, and so waits until everything is drawn. */
    fun read(width: Int, height: Int, y: Int, into: ByteBuffer)
}
