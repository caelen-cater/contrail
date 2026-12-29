package sh.contrail.phone

import android.content.Context
import android.content.Intent
import sh.contrail.shared.Device
import sh.contrail.shared.sky.SkyStage
import sh.contrail.sky.World

// The doors that tests use are only in debug builds.

@Suppress("UNUSED_PARAMETER")
internal fun prepareForTests(context: Context, intent: Intent) {}

internal fun staged(world: World): World = world

internal fun staged(sky: SkyStage): SkyStage = sky

@Suppress("UNUSED_PARAMETER")
internal fun prepareDisplayForTests(device: Device) {}
