package sh.contrail.tv

import android.content.Context
import android.content.Intent
import sh.contrail.shared.Device

// The doors that tests use are only in debug builds.

@Suppress("UNUSED_PARAMETER")
internal fun prepareForTests(context: Context, intent: Intent, device: Device) {}

internal fun forTests(): Staged? = null
