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
- **One triangle that covers a picture** needs nothing of what was there before, so the card does not read it. That is the most that a card like this can be spared.
- **No command buffer has more than twelve passes.** The system takes the card away from whoever keeps it busy for a second or so in one go, and a picture made anew after a jump has more than two hundred.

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

`parts` asks for some thirty small things with known answers: which row is the first, how colours mix, layers, depth, several samples. `node tools/parts.mjs` asks a browser for the same, so they are WebGL's answers and not this module's. `sky` draws the views that the sky is judged by (`sky/shots.js`), and `pace` measures. `JSC_useJIT=0` in front of it runs the script as Apple TV does. `.github/workflows/apple-sky.yml` does all that on one of GitHub's Macs.
