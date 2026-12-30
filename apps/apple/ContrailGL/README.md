# The sky without a browser

The living sky of a display is drawn by [`sky/`](../../../sky), in JavaScript and WebGL 2. Apple TV has no web view, and still draws it: JavaScriptCore, which every Apple system has, runs the same engine and the same page as a browser does, and this module is the WebGL that it talks to, on top of Metal. Nothing of the sky is written a second time.

```swift
let sky = EngineSky(folder, library: library, hear: { word in … }, gone: { why, more in … })   // a LivingSky (ContrailSky)
sky.view            // a UIView with a CAMetalLayer
sky.tell(order)     // the same words as to the page in a web view: SkyOrder and SkyWord
sky.close()
```

Where the app was built without the engine, or the card cannot keep up, the finished pictures stay, as on every other display.

## How it works

| | |
| --- | --- |
| `js/context.js` | WebGL 2, as much of it as the sky asks for. Every call becomes a few numbers in one list, so there is one step from JavaScript into Swift for a frame, and not two thousand. Uniforms go straight to their places in the block of their program |
| `js/host.js`, `js/document.js` | What else the page wants of a browser: a clock, timers, turns of the screen, a box, two canvases |
| `js/display.js` | Starts the page of the apps (`apps/android/shared/src/main/assets/sky/page.js`), which starts the scene of every display (`apps/receiver-linux/ui/screens/sky/scene`) |
| `Sources/ContrailGL/Card.swift` | Reads the list and tells Metal |
| `Sources/ContrailGL/Machine.swift` | JavaScriptCore with a clock and a card. Everything happens on a queue of its own, and nothing on the main thread |
| `Sources/ContrailGL/EngineSky.swift` | The view, the turns of the screen, and the end |
| `tools/make.mjs` | Makes what is not Swift, see below |

- **Shaders are translated before, not on the device.** `tools/collect.mjs` runs the sky with a card that draws nothing, through every step, view and weather, and writes down each program that it asks for. `tools/translate.mjs` turns them into Metal's language with glslang and SPIRV-Cross. Both belong to the build and nothing of them is in the app. On the device a program is found by a number made of the letters of its text. One that is missing ends the sky at once, and the pictures come back.
- **The land comes ready made.** It takes five seconds in a browser. An app on Apple TV gets no compiler for JavaScript, and there it would take more than a minute.
- **Rows begin at the foot.** WebGL counts the rows of a picture from below and Metal from above. Every corner is turned over in the translated shader, so a picture lies in memory as WebGL has it, and what a shader looks up, `gl_FragCoord` and slopes agree by themselves. Only what is shown is turned back.
- **What goes from the corners of a triangle to its pixels is joined by name.** glslang numbers it for each of the two stages by itself, and where they do not declare it alike a pixel reads memory that nobody wrote, on which every card hung.
- **New memory is empty.** WebGL promises that, and Metal does not. So whatever is drawn into for the first time is wiped before.
- **One triangle that covers a picture** needs nothing of what was there before, so the card does not read it. That is the most that a card like this can be spared.
- **No command buffer has more than twelve passes.** The system takes the card away from whoever keeps it busy for long in one go, and a picture made anew after a jump has more than two hundred.

## Make it

```bash
brew install glslang spirv-cross
```

```bash
bun apps/apple/ContrailGL/tools/make.mjs
```

This takes half a minute and leaves `build/engine`, which goes into the app as it is, and `build/metal`, which Xcode compiles. `apps/apple/scripts/generate.sh` puts them into the project when they are there. **After every change in `sky/` or in the display's scene it has to run again.** On Linux the two tools are called `glslang-tools` and `spirv-cross`, and everything but Metal's own compiler runs there too.

## Try it

`gl-try` is a program for a Mac that draws without an app:

```bash
swift build -c release && scripts/metallib.sh build
```

```bash
.build/release/gl-try build pictures triangle
```

```bash
.build/release/gl-try build pictures parts
```

```bash
.build/release/gl-try build pictures sky good 960x540 hill-noon,bay,beside
```

```bash
.build/release/gl-try build pictures pace low 1920x1080 hill-noon,bay
```

`parts` asks for some thirty small things with known answers: which row is the first, how colours mix, layers, depth, several samples. `node tools/parts.mjs` asks a browser for the same, so they are WebGL's answers and not this module's. `sky` draws the views that the sky is judged by (`sky/shots.js`), and `pace` measures. `page` runs the whole page of a display, and `nojit` in front of any of them runs the script without a compiler, as Apple TV does. More of these words are at the top of `Sources/gl-try/main.swift`. `.github/workflows/apple-sky.yml` does all that on one of GitHub's Macs.

`node tools/check.mjs`, with Bun, needs neither a Mac nor a card: it runs the whole page in a room with no browser in it, and says whether it asks for anything that is not here. The workflow does it after every change of the sky and of the display's scene, because whoever makes one may not know of this.

## What was measured

On one of GitHub's Macs with an Apple processor, whose card is an M1's behind a virtual machine ("Apple Paravirtual device"). Everything at 1920 by 1080. The script ran without a compiler for JavaScript, as on an Apple TV, in the steps `low` and `least`, and in `good` with whatever that Mac allows, which made no difference to speak of.

| | card, a frame | script, a frame |
| --- | --- | --- |
| the display's hill, `good` / `low` / `least` | 9 / 4.8 / 3.6 | 2, and 4 to 8 in every sixth |
| rain from the hill, `low` | 5.5 | 1.3, and 7 in every sixth |
| the bay, moving, `good` / `low` / `least` | 14 / 8.5 / 6.3 | 10, and 13 to 18 at times |
| beside an aircraft, moving, `good` | 18 | 10 |

The whole page of a display, by day, in rain and above the clouds, kept to a picture every 33 ms, found *good* and then *best* for this card, and could be seen 10 to 12 s after it had been asked for.

Seven views, by day, at dusk and at night, in rain, above the clouds and among houses, differ from what Chromium draws of the same moment by 0.1 to 0.5 of 255 steps in the mean.

No Apple TV has been tried. Reckoned from what their cards are said to manage, the third Apple TV 4K (A15) should bear the step *good* or *low*, and the first two (A10X, A12) *low* or less. Which it is the page finds out by itself behind the finished picture, as everywhere: where only the plainest step is left, the picture stays. In a simulator the card's clock says next to nothing, so there the step is always the finest.
