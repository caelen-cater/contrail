# The Contrail mark

Three streaks at 45 degrees: a long one between two short ones. The word beside it is Geist SemiBold, set close (-0.04 em) and drawn as outlines, so nobody needs the font.

| File | For |
| --- | --- |
| `contrail-mark.svg` | The mark in one colour, `currentColor`: solid dark on light, solid light on dark. A page that wants it in colour sets the fill of `.mark-1`, `.mark-2` and `.mark-3` from the `mark` tokens |
| `contrail-logo.svg` | The mark and the word, the same way |
| `contrail-logo-on-light.svg`, `contrail-logo-on-dark.svg` | The logo in colour, for a place that cannot style it, such as the README |
| `contrail-icon.svg` | The app icon with its rounded corners, also for small sizes such as a browser tab |
| `contrail-icon-square.svg` | The same without corners, for systems that cut their own. The PNG files in `apps/web/public` are drawn from it |
| `send-to-contrail.svg` | "Send to Contrail": the streaks on their way into a display |

The colours are in `design/tokens.json` under `mark`: three teals for a light ground, three brighter ones for a dark ground, and the ground of the app icon. Geist is by The Geist Project Authors, under the SIL Open Font License 1.1.
