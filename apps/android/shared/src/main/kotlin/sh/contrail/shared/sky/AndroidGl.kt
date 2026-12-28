package sh.contrail.shared.sky

import android.opengl.GLES20
import java.nio.ByteBuffer
import java.nio.FloatBuffer
import sh.contrail.sky.Gl

/** The graphics card of this device, for the thread that has it. */
internal class AndroidGl : Gl {
    override val renderer: String = GLES20.glGetString(GLES20.GL_RENDERER).orEmpty()
    private val one = IntArray(1)

    init {
        val range = IntArray(2)
        GLES20.glGetShaderPrecisionFormat(GLES20.GL_FRAGMENT_SHADER, GLES20.GL_HIGH_FLOAT, range, 0, one, 0)
        // The drifts and the clocks of the sky need 23 bits to keep their fraction. With less the clouds would be blocks.
        check(one[0] >= 23) { "$renderer counts with ${one[0]} bits only" }
        GLES20.glDisable(GLES20.GL_DEPTH_TEST)
        GLES20.glDisable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA)
    }

    override fun program(name: String, vertex: String, fragment: String, attributes: List<String>): Int {
        val program = GLES20.glCreateProgram()
        for ((kind, source) in listOf(GLES20.GL_VERTEX_SHADER to vertex, GLES20.GL_FRAGMENT_SHADER to fragment)) {
            val shader = GLES20.glCreateShader(kind)
            GLES20.glShaderSource(shader, source)
            GLES20.glCompileShader(shader)
            GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, one, 0)
            check(one[0] == GLES20.GL_TRUE) { "$name: ${GLES20.glGetShaderInfoLog(shader)}" }
            GLES20.glAttachShader(program, shader)
        }
        attributes.forEachIndexed { i, attribute -> GLES20.glBindAttribLocation(program, i, attribute) }
        GLES20.glLinkProgram(program)
        GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, one, 0)
        check(one[0] == GLES20.GL_TRUE) { "$name: ${GLES20.glGetProgramInfoLog(program)}" }
        return program
    }

    override fun useProgram(program: Int) = GLES20.glUseProgram(program)

    override fun uniform(program: Int, name: String) = GLES20.glGetUniformLocation(program, name)

    override fun set(place: Int, value: Int) = GLES20.glUniform1i(place, value)

    override fun set(place: Int, size: Int, values: FloatArray) = when (size) {
        1 -> GLES20.glUniform1fv(place, values.size, values, 0)
        2 -> GLES20.glUniform2fv(place, values.size / 2, values, 0)
        3 -> GLES20.glUniform3fv(place, values.size / 3, values, 0)
        else -> GLES20.glUniform4fv(place, values.size / 4, values, 0)
    }

    override fun texture(): Int {
        GLES20.glGenTextures(1, one, 0)
        return one[0]
    }

    override fun bindTexture(unit: Int, texture: Int) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
    }

    override fun image(unit: Int, width: Int, height: Int, pixels: ByteBuffer?) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, width, height, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixels)
    }

    override fun reading(unit: Int, smooth: Boolean, repeating: Boolean) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
        val filter = if (smooth) GLES20.GL_LINEAR else GLES20.GL_NEAREST
        val wrap = if (repeating) GLES20.GL_REPEAT else GLES20.GL_CLAMP_TO_EDGE
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, filter)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, filter)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, wrap)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, wrap)
    }

    override fun framebuffer(texture: Int): Int {
        GLES20.glGenFramebuffers(1, one, 0)
        val it = one[0]
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, it)
        GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, texture, 0)
        return it
    }

    override fun bindFramebuffer(framebuffer: Int) = GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, framebuffer)

    override fun viewport(width: Int, height: Int) = GLES20.glViewport(0, 0, width, height)

    override fun rows(from: Int, count: Int, width: Int) {
        GLES20.glEnable(GLES20.GL_SCISSOR_TEST)
        GLES20.glScissor(0, from, width, count)
    }

    override fun allRows() = GLES20.glDisable(GLES20.GL_SCISSOR_TEST)

    override fun buffer(): Int {
        GLES20.glGenBuffers(1, one, 0)
        return one[0]
    }

    override fun fill(buffer: Int, data: FloatBuffer) {
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, buffer)
        GLES20.glBufferData(GLES20.GL_ARRAY_BUFFER, data.remaining() * 4, data, GLES20.GL_DYNAMIC_DRAW)
    }

    override fun corners(buffer: Int, sizes: IntArray) {
        GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, buffer)
        var offset = 0
        for (i in 0 until 4) {
            if (i >= sizes.size) {
                GLES20.glDisableVertexAttribArray(i)
                continue
            }
            GLES20.glEnableVertexAttribArray(i)
            GLES20.glVertexAttribPointer(i, sizes[i], GLES20.GL_FLOAT, false, sizes.sum() * 4, offset)
            offset += sizes[i] * 4
        }
    }

    override fun triangles(first: Int, count: Int) = GLES20.glDrawArrays(GLES20.GL_TRIANGLES, first, count)

    override fun strip(first: Int, count: Int) = GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, first, count)

    override fun blending(on: Boolean) = if (on) GLES20.glEnable(GLES20.GL_BLEND) else GLES20.glDisable(GLES20.GL_BLEND)

    override fun read(width: Int, height: Int, y: Int, into: ByteBuffer) =
        GLES20.glReadPixels(0, y, width, height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, into)
}
