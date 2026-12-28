package sh.contrail.phone

import android.app.Application
import android.content.Context
import android.os.Looper
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import sh.contrail.core.DeviceKind
import sh.contrail.engine.sending.Source

/** The service without a screen to film. The desk behind it is the real one, and its display is never there. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class SharingServiceTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private lateinit var phone: Phone
    private lateinit var service: ServiceController<SharingService>
    private val shadow get() = shadowOf(service.get())

    @Before
    fun aDisplay() {
        phone = Phone.get(context)
        assertTrue(phone.kind == DeviceKind.Phone)
        phone.settings.change { it.copy(relay = "127.0.0.1:9") }
        phone.desk.open("contrail://c/mfrggzdfmztwq2lknnwg?r=127.0.0.1:9#k=AAECAwQFBgcICQoLDA0ODw")
        until("a display") { phone.desk.view.value.display != null }
        service = Robolectric.buildService(SharingService::class.java).create()
    }

    private fun until(what: String, test: () -> Boolean) {
        val deadline = System.nanoTime() + 5_000_000_000
        while (!test()) {
            assertTrue("no $what", System.nanoTime() < deadline)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    private fun start(action: String, id: Int) = service.get().onStartCommand(SharingService.intent(context, action), 0, id)

    private fun stays() {
        repeat(30) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertFalse("it has ended", shadow.isStoppedBySelf)
    }

    @Test
    fun `it ends by itself when nobody wants the screen any more that the person has agreed to share`() {
        phone.desk.choosing(Source.SCREEN)
        until("wish") { phone.desk.view.value.needed == Source.SCREEN }
        // Somebody says no on the display, while the question of the system is still open here.
        phone.desk.cancel()
        until("end of the wish") { phone.desk.view.value.needed == null }
        start(SharingService.SCREEN, 1)
        assertNotNull("Android ends an app whose service shows no notification", shadow.lastForegroundNotification)
        until("end of the service") { shadow.isStoppedBySelf }
    }

    @Test
    fun `it stays for as long as the display may say yes, and stop in the notification ends it`() {
        phone.desk.choosing(Source.CAMERA)
        until("wish") { phone.desk.view.value.needed == Source.CAMERA }
        start(SharingService.FILE, 1)
        stays()
        start(SharingService.STOP, 2)
        until("end of the service") { shadow.isStoppedBySelf }
        assertTrue(phone.desk.view.value.needed == null)
    }
}
