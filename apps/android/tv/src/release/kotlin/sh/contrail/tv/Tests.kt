package sh.contrail.tv

import android.content.Context
import android.content.Intent
import android.view.KeyEvent
import sh.contrail.shared.Device
import sh.contrail.shared.sky.SkyPainter

// The doors that tests use are only in debug builds.

@Suppress("UNUSED_PARAMETER")
internal fun prepareForTests(context: Context, intent: Intent, device: Device, sky: SkyPainter) {}

internal fun forTests(): Staged? = null

@Suppress("UNUSED_PARAMETER")
internal fun heard(event: KeyEvent) {}
