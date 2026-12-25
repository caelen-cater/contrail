# The sky home screen

A home screen in two halves, so that each can be worked on without the other.

- The **scene** paints the sky: `scene/scene.js`
- The **face** is everything in front of it: the clock, the weather, the name of the display, the code and the QR code: `face/face.js`
- `screen.js` puts them together, tells both when the display changes size, and fades through black at the start and the end of a cast

Look at it with the preview page, which needs no receiver:

```
preview.html?screen=sky&hour=18.2&weather=partly&place=41.88,-87.63&t=90
```

`preview.html` lists its query in a comment at the top: `state=`, `hour=`, `weather=`, `temp=`, `unit=`, `cloud=`, `wind=`, `from=`, `place=`, `clock=12` or `24`, `lite=1`, `motion=full`, `calm` or `still`, `code=K74-M9X2`, `name=`, `site=`. `t=40` holds the scene's own clock at 40 seconds and `face=none` hides the face. The state a screen is given is described in `../../README.md`.

## The scene

```js
// scene/scene.js
export default function scene(host, { lite, onLook }) {   // host: an empty element that fills the display
  return {                                                // onLook: called when look() has something new to say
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
  motion: null,           // or 'full', 'calm' or 'still': how much the sky moves. Null: the scene finds out
}
look = {
  tone: 'day',            // 'day', 'dusk' or 'night'
  light: 0.7,             // how bright the lower third of the picture is, 0 to 1
  ground: 'rgb(140 192 242)',   // its average colour
  sunHeight: 34,          // degrees above the horizon, negative below it
  horizon: 0.08,          // how far up from the foot the horizon line is, as a share of the height. 0 when there is none
  corners: {              // the darkest, the brightest and the middle luminance, on the same scale as `light`, behind the
    name: { min: 0.3, max: 0.5, mean: 0.36 },    // three places where words stand, as shares of the picture:
    left: { min: 0.55, max: 0.8, mean: 0.7 },    // the name x 0.03 to 0.20, y 0.02 to 0.12; the time x 0 to 0.36, y 0.77 to 0.95;
    right: { min: 0.5, max: 0.9, mean: 0.7 },    // the card x 0.66 to 1, y 0.50 to 0.95
  },
  top: 'rgb(28 92 190)',  // the colour at the top of the picture
  accent: 'rgb(255 244 230)',   // the light on the trails
  motion: 'full',         // 'full', 'calm' or 'still'. Where it is not 'full', a face moves nothing by itself either
}
```

`look()` describes the painted sky, cloud and exposure included, to within 0.06: the face picks its ink from it. It does
not count the trails, the rain in front or the glass. A sky that does not move (calm, still) is described as it was
painted, and the scene calls `onLook` when a new picture changes the answer.

`frost(panes)` takes `[{ x, y, width, height, radius, opacity }]`, in CSS pixels from the host's top left corner. Inside each
rounded rectangle the scene shows its own sky blurred, as frosted glass would (about 3.4vmin of blur, a little more
saturated), mixed in by `opacity`. The scene has the sky as a texture already, so this costs next to nothing, where a
`backdrop-filter` over a canvas that is redrawn on every frame costs a blur on every frame. The face calls it whenever
its panes move or change size, during its own entrance too, and at most once a frame. It may be called before the first
sky is there: the glass then comes in with that sky. A scene that cannot do it (no WebGL) returns false, and the face's
glass becomes a tint the sky shows through.

The panes also tell the scene where to hold a low sun: in the widest gap at the foot of the picture in which the disc
has room, else in open sky beside the panes. A rectangle with `opacity: 0` is no glass and nothing is drawn for it, but
the sun keeps out of it, so a face can send the box of words that stand straight on the sky.

What moves must be worked out from the time, the scene's own clock and a seed, and never from what the last frame happened to be: the display can be woken at any moment and has to show a sky that looks as if it had been there all along, old trails included.

### What is in the picture

`painted.js` is the sky itself, one fragment shader (the air,
the sun and moon where they really stand, stars that turn, thin high cloud, a middle deck of cloudlets when the sky is
about half cloud, heap clouds that are followed along the line of sight as vapour over a round earth, a closed sky and
its rain, far hills). It is slow, so `scene.js` has it painted into a texture a few rows at a time and the display
fades from each finished sky to the next. `ribbons.js` and `traffic.js` make the aircraft and their trails, which are
drawn as geometry on every frame: which flights there are follows from the time alone. The painted sky hands on in
its alpha how much low cloud hides what is far up, and the trails are hidden by it. `flat.js` is the same sky on a
plain canvas for a display without WebGL.

A sky that moves goes over to a new weather report in a minute and a half, so that nobody in the room looks up. Two
reports less than four minutes apart are taken over at once: that is an owner naming another place. The aircraft and
their trails go by the wind of the day, not of the report, which would swing every trail in the sky when it turns.

The scene writes what it is doing to `.sky-scene-box`, for whoever debugs it: `data-mode` (`arriving`, then `full`,
`calm`, `still`, `frozen` for a held clock, `flat` without WebGL), `data-judged` (why it is calm), `data-canvas`,
`data-painted`, `data-cost` (nanoseconds a pixel of sky), `data-renew`, `data-frames`, `data-frame`.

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
    ready,              // a promise: the stylesheet and the letters are there. screen.js holds its black until then
    destroy() {},
  }
}
```

The face loads its own stylesheet with `new URL('./face.css', import.meta.url)` and hides itself until that is in. Its
selectors start with `.sky-face`, the scene's with `.sky-scene`. Fonts come from `design/fonts`, through the tokens.

Three things stand on the picture. The display's name is at the top left. The time, with a small drawing of the weather
and the temperature next to it, stands low on the left, straight on the sky. Low on the right is a small card: the QR
code, a dividing bar, "Go to contrail.sh and enter", and the code, under the QR code (`tall`) or beside it (`wide`). A
display too narrow for the time beside a wide card gets the tall one. `state.show` says what the owner wants to see:

| `state.show` | What the face does |
| --- | --- |
| `name`, `clock`, `date` | Shows or hides them. The date stands over the time |
| `weather` | `off`; `simple`: a drawing and the temperature; `detailed`: also the sky in words, today's high and low and the place, under the time. None of it while `state.weather` is null |
| `card` | `tall` or `wide` |

The card is paper, and its margin is the four modules of quiet that a QR code needs. From dusk on, and under a sky as
dark as that, only the QR code stands on paper and the words beside it on smoked glass, with light ink. The time wears
the ink of the card. The name goes by its own corner of the sky, which is much deeper than the foot at noon. Whatever
the QR code touches is counted in modules of whole pixels, six at 1080p and four at 720p. The face keeps still where
`look().motion` is not `full`.

## How much it may cost

A receiver runs all day, in WebKit (WebKitGTK on a desktop, WPE on a Raspberry Pi), and nothing may be fetched from the
internet while it runs. The sky is shown in one of three ways:

- **Full**: a display with a graphics card. WebGL 1 only, with `mediump` as a fallback where `highp` is missing. At
  most 30 frames a second; a computer that cannot keep up draws fewer frames, then paints its skies less often, and
  only then anything coarser. No `backdrop-filter` over the sky: ask the scene to `frost()`.
- **Calm**: a display on which the processor draws every frame (no graphics card, or one the browser cannot use).
  One sky at the display's own size, with the aircraft and trails of its moment. It is made again for every minute
  of the clock and comes in with three frames, the first as the clock's digits change. Between two minutes nothing
  runs: no frame, and one timer, for the next minute.
- **Still** (`lite` true: 1 GB of memory or less; or `prefers-reduced-motion`): a smaller picture (1280x720 at
  most), made again every 45 or 60 seconds and brought in slowly. Nothing moves by itself, but the sky still
  follows the day.

The scene chooses by itself. `lite` or reduced motion gives still. Otherwise it reads the renderer's name where the
browser gives one: llvmpipe, SwiftShader and their like are calm from the first sky. WebKit gives none, so there the
scene measures: about once a second it draws three frames in a row, and when five such measurements in a row say
that a frame costs the page more than 25 ms, the display is calm for as long as the page lives. Until a measurement
says frames are cheap the sky is shown standing still, so that nobody sees it stutter while the scene finds out.
`state.motion` overrides all of it.

Measured in the receiver's WebKit at 1920x1080 on a computer with four cores and no graphics card: a moving sky kept
more than one core busy (110 to 160 per cent) at four to six frames a second. Calm costs about 4 per cent of one core
over three minutes with the real clock running. Nobody has measured a display with a graphics card yet.

On a display that is calm or still, the rest of the page keeps still too, because every frame the page shows costs
such a display a quarter of a second of one core:

- `screen.js` sets `data-dear` on the root element there, and `lib/shared.css` then makes the page's drift one step
  where it is a transition of four seconds elsewhere.
- A face moves nothing by itself: no digit that fades in, no slide.
- Nothing in the page changes between two minutes. What changes on the minute changes with the sky.

And always:

- Without WebGL, the screen still shows a sky, and the face never depends on the scene.
- Mark what stands still with `data-drift`: the page moves those parts by a few pixels every minute, for OLED screens.
- In WebKitGTK, a canvas with its own `will-change` can come back empty after it has been hidden. Put `will-change` on its parent.
- WebKitGTK has no WebGL on an `OffscreenCanvas`: the sky is painted on the one visible canvas.
