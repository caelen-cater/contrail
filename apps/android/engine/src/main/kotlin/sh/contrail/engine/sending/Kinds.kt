package sh.contrail.engine.sending

/** What a file is, by the end of its name. Only what a display might play: it says itself what it does play. */
object Kinds {
    private val KINDS = mapOf(
        "mp4" to "video/mp4", "m4v" to "video/mp4", "mov" to "video/quicktime", "mkv" to "video/x-matroska", "webm" to "video/webm",
        "ts" to "video/mp2t", "m2ts" to "video/mp2t", "mts" to "video/mp2t", "ogv" to "video/ogg", "avi" to "video/x-msvideo",
        "mpg" to "video/mpeg", "mpeg" to "video/mpeg", "m3u8" to "application/vnd.apple.mpegurl", "mpd" to "application/dash+xml",
        "mp3" to "audio/mpeg", "m4a" to "audio/mp4", "aac" to "audio/aac", "oga" to "audio/ogg", "ogg" to "audio/ogg", "opus" to "audio/ogg",
        "wav" to "audio/wav", "flac" to "audio/flac",
        "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "webp" to "image/webp", "gif" to "image/gif", "bmp" to "image/bmp",
    )

    fun mime(name: String): String? = KINDS[name.substringAfterLast('.', "").lowercase()]
}
