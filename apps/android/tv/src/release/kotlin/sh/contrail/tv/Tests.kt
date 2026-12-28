package sh.contrail.tv

import android.content.Intent
import androidx.compose.runtime.Composable
import sh.contrail.shared.Device
import sh.contrail.sky.World

// The doors that tests use are only in debug builds.

@Suppress("UNUSED_PARAMETER")
internal fun prepareForTests(intent: Intent, device: Device) {}

@Composable
internal fun forTests(world: World): World = world
