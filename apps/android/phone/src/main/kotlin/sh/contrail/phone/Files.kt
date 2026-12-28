package sh.contrail.phone

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import kotlin.math.max
import sh.contrail.engine.Log
import sh.contrail.engine.sending.Kinds
import sh.contrail.engine.sending.OutgoingFile

/** Files that other apps and the system lend us, ready for a display. Every call may take a moment. */
object Files {
    /** Nothing when it cannot be read. */
    fun read(context: Context, uri: Uri): OutgoingFile? = try {
        open(context, uri)
    } catch (error: IOException) {
        Log.error("a file cannot be read", error)
        null
    } catch (error: SecurityException) {
        Log.error("a file may not be read", error)
        null
    }

    private fun open(context: Context, uri: Uri): OutgoingFile {
        val resolver = context.contentResolver
        var name: String? = null
        if (uri.scheme == ContentResolver.SCHEME_CONTENT) {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) name = it.getString(0) }
        }
        val called = name ?: uri.lastPathSegment ?: "file"
        val mime = resolver.getType(uri)?.takeIf { it != "application/octet-stream" } ?: Kinds.mime(called)
        // Every display knows these kinds of picture. What phones make now, HEIC and AVIF, only some do.
        if (mime != null && mime.startsWith("image/") && mime !in PICTURES) return converted(context, uri, called)
        val size = resolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: throw IOException("nothing is there")
        if (size >= 0 && isSeekable(resolver, uri)) {
            return OutgoingFile(called, size, mime) { offset ->
                val file = resolver.openFileDescriptor(uri, "r") ?: throw IOException("nothing is there any more")
                ParcelFileDescriptor.AutoCloseInputStream(file).apply { channel.position(offset) }
            }
        }
        // A file that comes in one go, such as an attachment. The display wants to jump about in it.
        val copy = fresh(context, called)
        resolver.openInputStream(uri)?.use { from -> copy.outputStream().use(from::copyTo) } ?: throw IOException("nothing is there")
        return kept(copy, called, mime)
    }

    private fun isSeekable(resolver: ContentResolver, uri: Uri): Boolean = try {
        resolver.openFileDescriptor(uri, "r")?.use { FileInputStream(it.fileDescriptor).channel.position(0) }
        true
    } catch (_: IOException) {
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

    private fun kept(file: File, name: String, mime: String?) = OutgoingFile(name, file.length(), mime) { offset -> FileInputStream(file).apply { channel.position(offset) } }

    /** A place for one copy. The ones from before are not needed any more. */
    private fun fresh(context: Context, name: String): File {
        val folder = File(context.cacheDir, "outgoing").apply { mkdirs() }
        folder.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - DAY }?.forEach(File::delete)
        return File.createTempFile("file", "." + name.substringAfterLast('.', "bin").take(5), folder)
    }

    private val PICTURES = setOf("image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp")

    /** More than a 4K display has across. */
    private const val MOST_PIXELS = 4096
    private const val DAY = 86_400_000L
}
