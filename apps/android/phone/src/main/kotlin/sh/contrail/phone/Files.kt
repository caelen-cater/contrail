package sh.contrail.phone

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.math.max
import sh.contrail.engine.Log
import sh.contrail.engine.sending.Kinds
import sh.contrail.engine.sending.OutgoingFile

/** Files that other apps and the system lend us, ready for a display. Every call may take a long moment, and ends early with [CancellationSignal]. */
object Files {
    /** What its owner calls it. */
    fun name(context: Context, uri: Uri, stop: CancellationSignal = CancellationSignal()): String? = try {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) uri.lastPathSegment
        else context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null, stop)?.use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (error: Exception) {
        Log.info("a file has no name: $error")
        null
    }

    /** Nothing when it cannot be read. The apps that lend files are many, and fail in ways of their own. */
    fun read(context: Context, uri: Uri, stop: CancellationSignal = CancellationSignal()): OutgoingFile? = try {
        open(context, uri, stop)
    } catch (error: Exception) {
        Log.error("a file cannot be read", error)
        null
    }

    private fun open(context: Context, uri: Uri, stop: CancellationSignal): OutgoingFile {
        val resolver = context.contentResolver
        val name = name(context, uri, stop) ?: uri.lastPathSegment ?: "file"
        val mime = resolver.getType(uri)?.takeIf { it != "application/octet-stream" } ?: Kinds.mime(name)
        // Every display knows these kinds of picture. What phones make now, HEIC and AVIF, only some do.
        if (mime != null && mime.startsWith("image/") && mime !in PICTURES) return converted(context, uri, name)
        val file = resolver.openFileDescriptor(uri, "r", stop) ?: throw IOException("nothing is there")
        // It stays open: the permission to open it again ends with the screen that it was picked on, and a film is longer than that.
        if (file.statSize >= 0 && isSeekable(file)) return OutgoingFile(name, file.statSize, mime, file::close) { offset -> Part(file.dup(), offset) }
        // A file that comes in one go, such as an attachment. The display wants to jump about in it.
        val copy = fresh(context, name)
        try {
            ParcelFileDescriptor.AutoCloseInputStream(file).use { from -> copy.outputStream().use { to -> copy(from, to, stop) } }
        } catch (error: Exception) {
            copy.delete()
            throw error
        }
        return kept(copy, name, mime)
    }

    private fun copy(from: InputStream, to: OutputStream, stop: CancellationSignal) {
        val buffer = ByteArray(64 * 1024)
        while (true) {
            stop.throwIfCanceled()
            val read = from.read(buffer)
            if (read < 0) return
            to.write(buffer, 0, read)
        }
    }

    private fun isSeekable(file: ParcelFileDescriptor): Boolean = try {
        Os.lseek(file.fileDescriptor, 0, OsConstants.SEEK_SET)
        true
    } catch (_: ErrnoException) {
        false
    }

    private fun converted(context: Context, uri: Uri, name: String): OutgoingFile {
        val picture = ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val longest = max(info.size.width, info.size.height)
            if (longest > MOST_PIXELS) decoder.setTargetSize(info.size.width * MOST_PIXELS / longest, info.size.height * MOST_PIXELS / longest)
        }
        val copy = fresh(context, "picture.jpg")
        copy.outputStream().use { picture.compress(Bitmap.CompressFormat.JPEG, 92, it) }
        picture.recycle()
        return kept(copy, name.substringBeforeLast('.') + ".jpg", "image/jpeg")
    }

    private fun kept(file: File, name: String, mime: String?) =
        OutgoingFile(name, file.length(), mime, { file.delete() }) { offset -> Part(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY), offset) }

    /** A place for one copy. Those of an app that was stopped are still there. */
    private fun fresh(context: Context, name: String): File {
        val folder = File(context.cacheDir, "outgoing").apply { mkdirs() }
        folder.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - DAY }?.forEach(File::delete)
        return File.createTempFile("file", "." + name.substringAfterLast('.', "bin").take(5), folder)
    }

    /** A file from a place in it on. Duplicates of a descriptor share one place, so this one keeps its own. */
    private class Part(private val file: ParcelFileDescriptor, private var at: Long) : InputStream() {
        override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            val read = try {
                Os.pread(file.fileDescriptor, bytes, offset, length, at)
            } catch (error: ErrnoException) {
                throw IOException("the file cannot be read", error)
            }
            at += read
            return if (read > 0) read else -1
        }

        override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 0xff }

        override fun close() = file.close()
    }

    private val PICTURES = setOf("image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp")

    /** More than a 4K display has across. */
    private const val MOST_PIXELS = 4096
    private const val DAY = 86_400_000L
}
