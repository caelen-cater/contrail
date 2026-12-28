package sh.contrail.shared.media

import android.net.Uri
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.atomic.AtomicLong
import okhttp3.OkHttpClient
import okhttp3.Request
import sh.contrail.core.MediaSource
import sh.contrail.engine.ChannelFiles
import sh.contrail.engine.MediaEvent

/** Where the bytes of a cast come from: an address, or the sender itself over a data channel. */
@OptIn(UnstableApi::class)
internal class MediaOrigin private constructor(
    val uri: Uri,
    val name: String,
    val sources: DataSource.Factory,
    private val whole: () -> InputStream,
) {
    /** Everything from the start. Call it on a thread that may wait. */
    fun open(): InputStream = whole()

    companion object {
        fun of(source: MediaSource, client: OkHttpClient, files: ChannelFiles, report: (MediaEvent) -> Unit): MediaOrigin {
            val coming = Coming(report)
            return when (source) {
                is MediaSource.Url -> MediaOrigin(
                    source.url.toUri(), source.url.toUri().lastPathSegment.orEmpty(),
                    // It sends no cookies, because the client keeps none.
                    OkHttpDataSource.Factory(client).setUserAgent(USER_AGENT).setTransferListener(coming),
                ) {
                    val response = client.newCall(Request.Builder().url(source.url).header("User-Agent", USER_AGENT).build()).execute()
                    if (!response.isSuccessful) {
                        response.close()
                        throw IOException("the address answered ${response.code}")
                    }
                    response.body.byteStream()
                }
                is MediaSource.File -> MediaOrigin(
                    Uri.Builder().scheme(FILE).authority(source.id.toString()).appendPath(source.name).build(), source.name,
                    { ChannelSource(files, source.id, source.size).apply { addTransferListener(coming) } },
                ) { files.open(source.id, 0, source.size) }
            }
        }

        /** The scheme of addresses that only this app understands. */
        const val FILE = "contrail-file"
        private const val USER_AGENT = "Contrail"
    }

    /** Says once a second that data is coming in, however slowly. */
    private class Coming(private val report: (MediaEvent) -> Unit) : TransferListener {
        private val said = AtomicLong()

        override fun onTransferInitializing(source: DataSource, spec: DataSpec, isNetwork: Boolean) {}
        override fun onTransferStart(source: DataSource, spec: DataSpec, isNetwork: Boolean) {}
        override fun onTransferEnd(source: DataSource, spec: DataSpec, isNetwork: Boolean) {}

        override fun onBytesTransferred(source: DataSource, spec: DataSpec, isNetwork: Boolean, count: Int) {
            val now = System.nanoTime()
            val last = said.get()
            if ((last == 0L || now - last > 1_000_000_000) && said.compareAndSet(last, now)) report(MediaEvent.Data)
        }
    }

    /** A file on the other device, for Media3 to read as it reads any address. */
    private class ChannelSource(private val files: ChannelFiles, private val file: Long, private val size: Long) : BaseDataSource(true) {
        private var spec: DataSpec? = null
        private var stream: InputStream? = null
        private var left = 0L

        override fun open(dataSpec: DataSpec): Long {
            transferInitializing(dataSpec)
            if (dataSpec.position > size) throw IOException("the file ends before that")
            left = if (dataSpec.length == C.LENGTH_UNSET.toLong()) size - dataSpec.position else minOf(dataSpec.length, size - dataSpec.position)
            // What nobody will read must not be sent either: the end of the wish is the end of the stream.
            stream = files.open(file, dataSpec.position, dataSpec.position + left)
            spec = dataSpec
            transferStarted(dataSpec)
            return left
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (left == 0L) return C.RESULT_END_OF_INPUT
            val read = checkNotNull(stream).read(buffer, offset, minOf(length.toLong(), left).toInt())
            if (read < 0) return C.RESULT_END_OF_INPUT
            left -= read
            bytesTransferred(read)
            return read
        }

        override fun getUri(): Uri? = spec?.uri

        override fun close() {
            stream?.close()
            stream = null
            if (spec != null) {
                spec = null
                transferEnded()
            }
        }
    }
}
