package sh.contrail.phone

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings as SystemSettings
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.net.toUri
import sh.contrail.core.ContrailException
import sh.contrail.core.readRelayAddress
import sh.contrail.engine.sending.Content
import sh.contrail.engine.sending.Failure
import sh.contrail.engine.sending.Links
import sh.contrail.engine.sending.Reason
import sh.contrail.engine.sending.Scene
import sh.contrail.engine.sending.Source
import sh.contrail.phone.ui.Hands
import sh.contrail.phone.ui.Page
import sh.contrail.shared.media.sending.CameraFeed
import sh.contrail.shared.sky.SkyPainter

/** The app that shares: pick a display, pick what it shows, and control it. */
class MainActivity : ComponentActivity() {
    private lateinit var phone: Phone
    private val painter = SkyPainter()

    /** Where in the app the person is. It outlives a turn of the phone, and starts afresh with the app. */
    private var page by mutableStateOf(Page.MAIN)
    private var mayScan by mutableStateOf(true)

    /** The system says no to the sound without asking anybody. Only its settings can change that. */
    private var soundBlocked by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The sky goes on behind the buttons of the system, without a white bar under them.
        enableEdgeToEdge(navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT))
        phone = Phone.get(this)
        prepareForTests(this, intent)
        if (savedInstanceState == null) {
            // What the system asked for an earlier one has no answer any more, if that one was ended in the meantime.
            phone.desk.choseNothing()
            take(intent)
        } else {
            page = Page.entries[savedInstanceState.getInt(PAGE)]
        }
        setContent { Sharing(phone, painter, page, mayScan, soundBlocked, hands, onPage = ::go, onAway = { moveTaskToBack(true) }) }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt(PAGE, page.ordinal)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        prepareForTests(this, intent)
        take(intent)
    }

    override fun onStart() {
        super.onStart()
        phone.front()
        mayScan = page != Page.SCAN || allowed(Manifest.permission.CAMERA)
        if (soundBlocked && allowed(Manifest.permission.RECORD_AUDIO)) sound(true)
    }

    override fun onResume() {
        super.onResume()
        painter.still(false)
    }

    override fun onPause() {
        super.onPause()
        painter.still(true)
    }

    override fun onStop() {
        super.onStop()
        phone.back()
    }

    override fun onDestroy() {
        super.onDestroy()
        painter.close()
    }

    private fun allowed(permission: String) = ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

    private fun go(next: Page) {
        if (next == Page.SCAN && !allowed(Manifest.permission.CAMERA)) scanning.launch(Manifest.permission.CAMERA) else page = next
    }

    // ---------------------------------------------------------------- what other apps want

    /** A link of a display that was opened, or something from the share sheet. */
    private fun take(intent: Intent) {
        when (intent.action) {
            Intent.ACTION_VIEW -> intent.dataString?.let(phone.desk::open)
            Intent.ACTION_SEND -> {
                val file = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
                val link = Links.find(text)
                val address = Regex("https?://\\S+").find(text)?.value
                when {
                    file != null -> phone.show(this, file)
                    link != null -> phone.desk.open(link)
                    address != null -> Content.link(address)?.let(phone.desk::show)
                }
            }
            Phone.DISPLAY -> {}
            else -> return
        }
        // Somebody picked the display itself, in the share sheet or on the icon of the app.
        intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)?.let(phone.desk::display)
        page = Page.MAIN
        // The same thing must not be sent again when the phone is turned.
        setIntent(Intent(this, MainActivity::class.java))
    }

    // ---------------------------------------------------------------- what the system has to be asked

    private val scanning = registerForActivityResult(ActivityResultContracts.RequestPermission()) { yes ->
        mayScan = yes
        page = Page.SCAN
    }

    private val photo = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { it?.let { phone.show(this, it) } }

    private val file = registerForActivityResult(ActivityResultContracts.OpenDocument()) { it?.let { phone.show(this, it) } }

    private val screen = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val agreed = result.data
        if (result.resultCode == Activity.RESULT_OK && agreed != null) SharingService.screen(this, agreed, phone.choices.sound.value && allowed(Manifest.permission.RECORD_AUDIO)) else phone.desk.choseNothing()
    }

    /** Whatever the answer is, the screen is what the person wants to share. */
    private val before = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { askForScreen() }

    private val camera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { yes ->
        if (yes) SharingService.camera(this) else phone.desk.failed(Failure(Reason.CAMERA_BLOCKED, "the person or the system said no"))
    }

    private val sound = registerForActivityResult(ActivityResultContracts.RequestPermission()) { yes ->
        sound(yes)
        // After a first no it can be asked again. After that Android answers by itself, and nothing at all would seem to happen.
        soundBlocked = !yes && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)
    }

    private fun sound(on: Boolean) {
        soundBlocked = false
        phone.choices.sound(on)
    }

    private fun askForScreen() = screen.launch(getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent())

    private fun shareScreen() {
        phone.desk.choosing(Source.SCREEN)
        val wanted = buildList {
            if (phone.choices.sound.value && !allowed(Manifest.permission.RECORD_AUDIO)) add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33 && !phone.choices.askedToNotify && !allowed(Manifest.permission.POST_NOTIFICATIONS)) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        phone.choices.askedToNotify = true
        if (wanted.isEmpty()) askForScreen() else before.launch(wanted.toTypedArray())
    }

    private val hands = object : Hands {
        private val desk get() = phone.desk

        override fun display(id: String) = desk.display(id)
        override fun code(text: String, only: String?) = desk.code(text, only)
        override fun typing() = desk.typing()
        override fun home() = desk.home()
        override fun cancel() = desk.cancel()
        override fun forget(id: String) = desk.forget(id)
        override fun play(link: Content.Link) = desk.show(link)
        override fun number(text: String) = desk.number(text)
        override fun replace() = desk.replace()
        override fun stop() = desk.stop()
        override fun paused(paused: Boolean) = desk.paused(paused)
        override fun seek(position: Long) = desk.seek(position)
        override fun volume(level: Int?, muted: Boolean?) = desk.volume(level, muted)
        override fun retry() = desk.retry()
        override fun other() = desk.other()

        override fun again() {
            // The system has to ask again about a screen and a camera. A file and a link are where they were.
            when (val last = desk.view.value.last) {
                Source.SCREEN, Source.CAMERA -> share(last)
                else -> desk.again()
            }
        }

        override fun share(source: Source) {
            when (source) {
                Source.SCREEN -> shareScreen()
                Source.CAMERA -> {
                    desk.choosing(Source.CAMERA)
                    if (allowed(Manifest.permission.CAMERA)) SharingService.camera(this@MainActivity) else camera.launch(Manifest.permission.CAMERA)
                }
                Source.FILE -> file.launch(arrayOf("video/*", "audio/*", "image/*"))
                Source.LINK -> page = Page.ADDRESS
            }
        }

        override fun pickPhoto() = photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))

        override fun turnCamera() {
            (((desk.view.value.showing?.content as? Content.Live)?.feed) as? CameraFeed)?.flip()
        }

        override fun sound(on: Boolean) {
            if (on && !allowed(Manifest.permission.RECORD_AUDIO)) sound.launch(Manifest.permission.RECORD_AUDIO) else this@MainActivity.sound(on)
        }

        override fun systemSettings() = startActivity(Intent(SystemSettings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:$packageName".toUri()))

        override fun name(name: String) = phone.settings.change { it.copy(name = name) }

        override fun server(address: String): String? {
            if (address.isNotEmpty()) {
                try {
                    readRelayAddress(address)
                } catch (_: ContrailException) {
                    return "That is not an address. It looks like contrail.sh or 192.168.1.5:8443."
                }
            }
            phone.settings.change { it.copy(relay = address) }
            return null
        }

        override fun beDisplay() = startActivity(Intent(this@MainActivity, DisplayActivity::class.java))
    }

    /** The volume keys are for the display while it plays something. While it shows this screen, they are for this device. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val playing = playingThere() ?: return super.onKeyDown(keyCode, event)
        val by = when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> 5
            KeyEvent.KEYCODE_VOLUME_DOWN -> -5
            else -> return super.onKeyDown(keyCode, event)
        }
        phone.desk.volume(((if (playing.muted) 0 else playing.level) + by).coerceIn(0, 100), false)
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
        (playingThere() != null && (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)) || super.onKeyUp(keyCode, event)

    private fun playingThere() = phone.desk.view.value.takeIf { it.scene == Scene.REMOTE }?.playing?.takeUnless { it.isPicture }

    private companion object {
        const val PAGE = "page"
    }
}
