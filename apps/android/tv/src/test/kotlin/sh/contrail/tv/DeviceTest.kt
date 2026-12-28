package sh.contrail.tv

import android.app.Application
import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import sh.contrail.core.DeviceKind
import sh.contrail.shared.Device

/** This device as a display, with the real engine and no screens. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class DeviceTest {
    private fun Device.until(what: String, test: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000
        while (!test()) {
            assertTrue("no $what: ${receiver.view.value}", System.nanoTime() < deadline)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    @Test
    fun `an activity that is gone does not switch off the display of the next one`() {
        val device = Device.get(RuntimeEnvironment.getApplication(), DeviceKind.Tv, "contrail-tv/test")
        device.settings.change { it.copy(relay = "") }
        val (old, new) = Any() to Any()
        device.start(old)
        device.until("link") { device.receiver.view.value.pairing.url != null }
        val link = device.receiver.view.value.pairing.url
        device.start(new)
        // Android may say so seconds after it has shown the new one.
        device.stop(old)
        Thread.sleep(500)
        assertEquals(link, device.receiver.view.value.pairing.url)
        device.stop(new)
        device.until("end") { device.receiver.view.value.pairing.url == null }
        device.start(old)
        device.until("link again") { device.receiver.view.value.pairing.url != null }
        assertNotNull(device.receiver.view.value.pairing.qr)
        device.stop(old)
    }
}
