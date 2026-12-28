package sh.contrail.shared.display

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.withTransform

/** The mark of the product (design/icons/contrail-mark.svg): three streaks at 45 degrees. One colour, or one for each. */
@Composable
fun Mark(one: Color, modifier: Modifier = Modifier, two: Color = one, three: Color = one) {
    Canvas(modifier) {
        withTransform({
            // The drawing is 200 wide, and the streaks reach from 31 to 169 of it.
            scale(size.width / 138, size.height / 138, Offset.Zero)
            translate(-31f, -31f)
            rotate(-45f, Offset(100f, 100f))
        }) {
            val round = CornerRadius(13f)
            drawRoundRect(one, Offset(72f, 47f), Size(80f, 26f), round)
            drawRoundRect(two, Offset(28f, 87f), Size(144f, 26f), round)
            drawRoundRect(three, Offset(72f, 127f), Size(80f, 26f), round)
        }
    }
}
