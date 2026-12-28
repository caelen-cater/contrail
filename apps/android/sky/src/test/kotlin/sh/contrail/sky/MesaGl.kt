package sh.contrail.sky

import java.nio.ByteBuffer
import java.nio.FloatBuffer
import org.lwjgl.egl.EGL
import org.lwjgl.egl.EGL10.*
import org.lwjgl.egl.EGL12.EGL_OPENGL_ES_API
import org.lwjgl.egl.EGL12.EGL_RENDERABLE_TYPE
import org.lwjgl.egl.EGL12.eglBindAPI
import org.lwjgl.egl.EGL13.EGL_CONTEXT_CLIENT_VERSION
import org.lwjgl.egl.EGL13.EGL_OPENGL_ES2_BIT
import org.lwjgl.egl.EGL14.EGL_DEFAULT_DISPLAY
import org.lwjgl.opengles.GLES
import org.lwjgl.opengles.GLES20.*
import org.lwjgl.system.MemoryStack

/** OpenGL ES on a computer without a display, for pictures of the sky. */
class MesaGl(width: Int, height: Int) : Gl {
    init {
        MemoryStack.stackPush().use { stack ->
            val display = eglGetDisplay(EGL_DEFAULT_DISPLAY)
            val major = stack.mallocInt(1)
            check(eglInitialize(display, major, stack.mallocInt(1))) { "there is no EGL here" }
            EGL.createDisplayCapabilities(display)
            check(eglBindAPI(EGL_OPENGL_ES_API))
            val configs = stack.mallocPointer(1)
            val found = stack.mallocInt(1)
            eglChooseConfig(
                display,
                stack.ints(EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_NONE),
                configs, found,
            )
            check(found[0] > 0) { "no way to draw off the screen" }
            val surface = eglCreatePbufferSurface(display, configs[0], stack.ints(EGL_WIDTH, width, EGL_HEIGHT, height, EGL_NONE))
            val context = eglCreateContext(display, configs[0], EGL_NO_CONTEXT, stack.ints(EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE))
            check(eglMakeCurrent(display, surface, surface, context)) { "the context cannot be used" }
            GLES.createCapabilities()
        }
        glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA)
    }

    override val renderer: String = glGetString(GL_RENDERER).orEmpty()

    override fun program(name: String, vertex: String, fragment: String, attributes: List<String>): Int {
        val program = glCreateProgram()
        for ((kind, source) in listOf(GL_VERTEX_SHADER to vertex, GL_FRAGMENT_SHADER to fragment)) {
            val shader = glCreateShader(kind)
            glShaderSource(shader, source)
            glCompileShader(shader)
            check(glGetShaderi(shader, GL_COMPILE_STATUS) == GL_TRUE) { "$name: ${glGetShaderInfoLog(shader)}" }
            glAttachShader(program, shader)
        }
        attributes.forEachIndexed { i, attribute -> glBindAttribLocation(program, i, attribute) }
        glLinkProgram(program)
        check(glGetProgrami(program, GL_LINK_STATUS) == GL_TRUE) { "$name: ${glGetProgramInfoLog(program)}" }
        return program
    }

    override fun useProgram(program: Int) = glUseProgram(program)
    override fun uniform(program: Int, name: String) = glGetUniformLocation(program, name)
    override fun set(place: Int, value: Int) = glUniform1i(place, value)

    override fun set(place: Int, size: Int, values: FloatArray) = when (size) {
        1 -> glUniform1fv(place, values)
        2 -> glUniform2fv(place, values)
        3 -> glUniform3fv(place, values)
        else -> glUniform4fv(place, values)
    }

    override fun texture() = glGenTextures()

    override fun bindTexture(unit: Int, texture: Int) {
        glActiveTexture(GL_TEXTURE0 + unit)
        glBindTexture(GL_TEXTURE_2D, texture)
    }

    override fun image(unit: Int, width: Int, height: Int, pixels: ByteBuffer?) {
        glActiveTexture(GL_TEXTURE0 + unit)
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, pixels)
    }

    override fun reading(unit: Int, smooth: Boolean, repeating: Boolean) {
        glActiveTexture(GL_TEXTURE0 + unit)
        val filter = if (smooth) GL_LINEAR else GL_NEAREST
        val wrap = if (repeating) GL_REPEAT else GL_CLAMP_TO_EDGE
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, filter)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, filter)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, wrap)
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, wrap)
    }

    override fun framebuffer(texture: Int): Int {
        val it = glGenFramebuffers()
        glBindFramebuffer(GL_FRAMEBUFFER, it)
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0)
        return it
    }

    override fun bindFramebuffer(framebuffer: Int) = glBindFramebuffer(GL_FRAMEBUFFER, framebuffer)
    override fun viewport(width: Int, height: Int) = glViewport(0, 0, width, height)

    override fun rows(from: Int, count: Int, width: Int) {
        glEnable(GL_SCISSOR_TEST)
        glScissor(0, from, width, count)
    }

    override fun allRows() = glDisable(GL_SCISSOR_TEST)
    override fun buffer() = glGenBuffers()

    override fun fill(buffer: Int, data: FloatBuffer) {
        glBindBuffer(GL_ARRAY_BUFFER, buffer)
        glBufferData(GL_ARRAY_BUFFER, data, GL_DYNAMIC_DRAW)
    }

    override fun corners(buffer: Int, sizes: IntArray) {
        glBindBuffer(GL_ARRAY_BUFFER, buffer)
        var offset = 0L
        for (i in 0 until 4) {
            if (i >= sizes.size) {
                glDisableVertexAttribArray(i)
                continue
            }
            glEnableVertexAttribArray(i)
            glVertexAttribPointer(i, sizes[i], GL_FLOAT, false, sizes.sum() * 4, offset)
            offset += sizes[i] * 4
        }
    }

    override fun triangles(first: Int, count: Int) = glDrawArrays(GL_TRIANGLES, first, count)
    override fun strip(first: Int, count: Int) = glDrawArrays(GL_TRIANGLE_STRIP, first, count)
    override fun blending(on: Boolean) = if (on) glEnable(GL_BLEND) else glDisable(GL_BLEND)
    override fun read(width: Int, height: Int, y: Int, into: ByteBuffer) = glReadPixels(0, y, width, height, GL_RGBA, GL_UNSIGNED_BYTE, into)
}
