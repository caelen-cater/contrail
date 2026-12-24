# The sky home screen

A home screen in two halves, so that each can be worked on without the other.

- The **scene** paints the sky: `scene/scene.js`
- The **face** is everything in front of it: the clock, the weather, the name of the display, the code and the QR code: `face/face.js`
- `screen.js` puts them together, tells both when the display changes size, and fades through black at the start and the end of a cast

Look at it with the preview page, which needs no receiver:

```
preview.html?screen=sky&hour=18.2&weather=partly&place=41.88,-87.63&t=90
```

`preview.html` lists its query in a comment at the top: `state=`, `hour=`, `weather=`, `temp=`, `unit=`, `cloud=`, `wind=`, `from=`, `place=`, `clock=12`, `lite=1`, `code=K74-M9X2`, `name=`, `site=`. `t=40` holds the scene's own clock at 40 seconds and `face=none` hides the face. The state a screen is given is described in `../../README.md`.

## The scene

```js
// scene/scene.js
export default function scene(host, { lite }) {   // host: an empty element that fills the display
  return {
    set(world) {},     // the time, the place and the weather. Cheap: it is called on every change of state and every 20 seconds
    start() {},        // begin to draw. The host has its size by now
    stop() {},         // a cast has the display: no frames, no timers, until start() again
    resize() {},
    look() {},         // what the face has to know to stay readable, see below. Cheap, and valid after the first set()
    frost(panes) {},   // show the sky as through frosted glass inside these rectangles, see below. False if it cannot
    destroy() {},
  }
}
```

```js
world = {
  now: new Date(),        // the display's own clock and time zone
  hour: null,             // or an hour of a model day (sun up from 6.1 to 18.9), which then replaces `now` for where the sun is. For previews
  place: null,            // or { name, lat, lon }
  weather: null,          // or what the README says. Null means nobody knows: show fair weather that is not the same every day
  lite: false,            // a small computer: see "How much it may cost"
  freeze: null,           // or seconds: hold the scene's own clock there. Two pictures with the same query must then be the same picture
}
look = {
  tone: 'day',            // 'day', 'dusk' or 'night'
  light: 0.7,             // how bright the lower third of the picture is, 0 to 1
  ground: 'rgb(140 192 242)',   // its average colour
  sunHeight: 34,          // degrees above the horizon, negative below it
  horizon: 0.08,          // how far up from the foot the horizon line is, as a share of the height. 0 when there is none
  corners: {              // the darkest and the brightest luminance, 0 to 1, behind the two places where words stand,
    left: { min: 0.55, max: 0.8 },    // x 0 to 0.40 and y 0.60 to 0.95 of the picture, clouds and sun included
    right: { min: 0.5, max: 0.9 },    // x 0.54 to 1, the same rows
  },
  falling: false,         // rain or snow is being drawn
}
```

`look()` has to describe the picture as drawn, cloud and exposure included, to within 0.06: the face picks its ink from it.

`frost(panes)` takes `[{ x, y, width, height, radius, opacity }]`, in CSS pixels from the host's top left corner. Inside each
rounded rectangle the scene shows its own sky blurred, as frosted glass would (about 3.4vmin of blur, a little more
saturated), mixed in by `opacity`. The scene has the sky as a texture already, so this costs next to nothing, where a
`backdrop-filter` over a canvas that is redrawn on every frame costs a blur on every frame. The face calls it whenever
its panes move or change size, during its own entrance too, and at most once a frame. A scene that cannot do it (no
WebGL) returns false, and the face then makes its glass more opaque.

What moves must be worked out from the time, the scene's own clock and a seed, and never from what the last frame happened to be: the display can be woken at any moment and has to show a sky that looks as if it had been there all along, old trails included.

## The face

```js
// face/face.js
export default function face(host, state, { frost }) {   // host: an empty element that fills the display, above the scene. frost: see the scene
  return {
    update(state) {},   // the whole state, on every change
    look(look) {},      // from the scene, whenever it changes
    fit() {},           // the host has its size now, or a new one
    enter() {},         // may return a promise: come in, in about --motion-arrive (620 ms)
    leave() {},         // may return a promise: go out, in about --motion-depart (520 ms). screen.js fades to black at the same time
    destroy() {},
  }
}
```

The face loads its own stylesheet with `new URL('./face.css', import.meta.url)`. Its selectors start with `.sky-face`, the scene's with `.sky-scene`. Fonts come from `design/fonts`, through the tokens.

## How much it may cost

A receiver runs all day, in WebKit (WebKitGTK on a desktop, WPE on a Raspberry Pi), and nothing may be fetched from the internet while it runs.

- **Full** (`lite` false): a laptop, a mini PC, a Raspberry Pi 4 or 5. WebGL 1 only, with `mediump` as a fallback where `highp` is missing. At most 30 frames a second, and a coarser picture instead of a slower one when the computer cannot keep up. No `backdrop-filter` over the sky: ask the scene to `frost()`.
- **Lite** (`lite` true): 1 GB of memory or less. Close to free: a still picture that is renewed now and then is fine, a loop that draws all the time is not.
- With `prefers-reduced-motion`, nothing moves by itself, but the sky still follows the day.
- Without WebGL, the screen still shows a sky, and the face never depends on the scene.
- Mark what stands still with `data-drift`: the page moves those parts by a few pixels every minute, for OLED screens.
- In WebKitGTK, a canvas with its own `will-change` can come back empty after it has been hidden. Put `will-change` on its parent.
