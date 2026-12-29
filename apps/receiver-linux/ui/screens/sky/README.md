# The sky home screen

A home screen in two halves, so that each can be worked on without the other.

- The **scene** is the sky: `scene/scene.js`
- The **face** is everything in front of it: the clock, the weather, the name of the display, the code and the QR code: `face/face.js`
- `screen.js` puts them together, tells both when the display changes size, and fades through black at the start and the end of a cast

Look at it with the preview page, which needs no receiver:

```
preview.html?screen=sky&hour=18.2&weather=partly&view=above&t=90
```

`preview.html` lists its query in a comment at the top: `state=`, `hour=`, `weather=`, `temp=`, `unit=`, `cloud=`, `wind=`, `from=`, `place=`, `view=`, `clock=12` or `24`, `pictures=1`, `quality=`, `motion=full`, `calm` or `still`, `code=K74-M9X2`, `name=`, `site=`. `t=40` holds the scene's own clock at 40 seconds and `face=none` hides the face. The state a screen is given is described in `../../README.md`.

## The scene

```js
// scene/scene.js
export default function scene(host, { lite, stills, onLook, onShown }) {   // host: an empty element that fills the display
  return {                                                // onLook: called when look() has something new to say
    set(world) {},     // the time, the place and the weather. Cheap: it is called on every change of state and every 20 seconds
    start() {},        // begin to draw. The host has its size by now
    stop() {},         // a cast has the display: no frames, no timers, until start() again
    resize() {},
    look() {},         // what the face has to know to stay readable, see below. Cheap, and valid after the first set()
    frost(panes) {},   // show the sky as through frosted glass inside these rectangles, see below
    destroy() {},
  }
}
```

```js
world = {
  now: new Date(),        // the display's own clock and time zone
  hour: null,             // or an hour of a model day (sun up from 6.1 to 18.9), which then replaces `now` for where the sun is. For previews
  place: null,            // or { name, lat, lon }
  weather: null,          // or what the README says. Null means nobody knows: fair weather that is not the same every day
  view: 'ground',         // 'ground', 'above' or 'turns': where the sky is seen from
  lite: false,            // a computer that is known not to be able to draw the living sky
  freeze: null,           // or seconds: hold the scene's own clock there. Two pictures with the same query must then be the same picture
  motion: null,           // or 'full', 'calm' or 'still': how much the sky moves. Null: the scene finds out
  quality: null,          // or a step of sky/src: 'best', 'good', 'low', 'least'. Null: as this computer can
}
look = {
  tone: 'day',            // 'day', 'dusk' or 'night'
  light: 0.7,             // how bright the lower third of the picture is, 0 to 1
  ground: 'rgb(140 192 242)',   // its average colour
  sunHeight: 34,          // degrees above the horizon, negative below it
  horizon: 0.07,          // how far up from the foot the horizon line is, as a share of the height
  corners: {              // the darkest, the brightest and the middle luminance, on the same scale as `light`, behind the
    name: { min: 0.3, max: 0.5, mean: 0.36 },    // three places where words stand (WORDS in scene/look.js)
    left: { min: 0.55, max: 0.8, mean: 0.7 },
    right: { min: 0.5, max: 0.9, mean: 0.7 },
  },
  top: 'rgb(28 92 190)',  // the colour at the top of the picture
  accent: 'rgb(255 244 230)',
  motion: 'full',         // 'full', 'calm' or 'still'. Where it is not 'full', a face moves nothing by itself either
}
```

`look()` describes the picture that is on the display. The living sky reads a tiny copy of itself every four seconds, which the card hands over when it has the time, and a finished picture knows it of itself. The face picks its ink from it.

`frost(panes)` takes `[{ x, y, width, height, radius, opacity }]`, in CSS pixels from the host's top left corner. Inside each rounded rectangle the scene shows its own sky blurred, as frosted glass would, mixed in by `opacity`. It costs next to nothing (`scene/glass.js`), where a `backdrop-filter` over a canvas that is drawn on every frame costs a blur on every frame. The face calls it whenever its panes move or change size.

The panes also tell the scene where to hold a low sun: in the widest gap at the foot of the picture, or else where the face reaches least far up. A rectangle with `opacity: 0` is no glass, but the sun keeps out of it, so a face can send the box of words that stand straight on the sky.

What moves is worked out from the time, the scene's own clock and a seed, and never from what the last frame happened to be: a display that is woken at any moment shows a sky that looks as if it had been there all along, old trails included.

### What is in the picture

The sky is drawn by [`sky/src`](../../../../../sky/README.md), which `../../sky` leads to. This folder decides which moment it shows:

| File | |
| --- | --- |
| `scene/scene.js` | Which of the two is seen: the living sky or a finished picture |
| `scene/live.js` | The living sky: its frames, a new weather report (a minute and a half from one to the next), another view (a slow dissolve), what a lost graphics card does |
| `scene/pictures.js` | The finished pictures, and how two of them make the light of one hour |
| `scene/outlook.js` | From the state to a moment: the view, the lens, the kind of weather |
| `scene/bearing.js` | Which way the display looks |
| `scene/glass.js`, `scene/look.js` | The frosted glass, and what the picture is like behind the words |
| `stills/` | The finished pictures, made by `apps/receiver-linux/stills`: every one for a display that lies and for one that stands upright (`-tall`) |

**From the ground** the display stands on a hill over a bay, under the weather there is. The sun, the moon and the stars are as high as they are at that place at that time. Their bearing is another matter. The land is made up, so its north may lie anywhere, and the heavens turn about the hill a little slower or faster than they do outside: that way sunrise, sunset and the moon all come to pass in the picture, and not behind it.

**Above the clouds** it hangs at the height at which aircraft fly. `turns` has each view for half an hour.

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

A receiver runs all day, in WebKit (WebKitGTK) or WebView2, and nothing may be fetched from the internet while it runs. The sky is there in one of three ways:

- **Full**: a display with a graphics card. At most 30 frames a second. `sky/src` finds out how finely this card can draw, and goes down by steps where it is too slow. No `backdrop-filter` over the sky: ask the scene to `frost()`.
- **Calm** (`prefers-reduced-motion`): the same sky standing still, finished with many passes, and another one every three minutes.
- **Pictures** (`motion: 'still'` in `look()`): a computer that cannot draw it. The pictures come with the program, and nothing is worked out but their mixture, once a minute.

The scene chooses by itself. The receiver says `lite` on a computer with 1 GB of memory or less, on a Raspberry Pi and where Linux has no graphics card to draw with. The page reads the name of the card where the browser gives one: llvmpipe, SwiftShader, Microsoft's Basic Render Driver and their like get pictures. And a living sky that has not kept up for some seconds, at its last step, gives way to them for as long as the page lives. `state.motion` overrides all of it.

A picture is there from the first moment on every display, so nobody waits for the living sky: it comes in over the picture when it is ready. When the graphics card is lost (a computer that slept, a new driver) the picture comes back, and the living sky eight seconds later. Three losses in ten minutes, and the pictures stay for a while. So they do when the sky became too slow: if it had kept up for two minutes, something else kept the computer busy, and it is tried again after five minutes, then after ten, twenty and so on up to a day. A sky that has never kept up is not tried again until the display starts. A minute into a cast the sky gives its memory back.

Where the look says that motion is not full, the rest of the page keeps still too, because there every frame that the page shows is dear:

- `screen.js` sets `data-dear` on the root element, and `lib/shared.css` then makes the page's drift one step where it is a transition of four seconds elsewhere.
- A face moves nothing by itself: no digit that fades in, no slide.
- Nothing in the page changes between two minutes. What changes on the minute changes with the picture.

And always:

- Without WebGL the screen still shows a sky, and the face never depends on the scene.
- Mark what stands still with `data-drift`: the page moves those parts by a few pixels every minute, for OLED screens.
- In WebKitGTK, a canvas with its own `will-change` can come back empty after it has been hidden. Put `will-change` on its parent.

The scene writes what it is doing to `.sky-scene-box`, for whoever debugs it: `data-mode` (`pictures`, then `full` or `calm`, or `frozen` for a held clock), `data-painted` (`picture` or `sky`), `data-ended` (why the living sky ended: `lost`, `slow`, `failed`), `data-pace` (milliseconds from frame to frame), `data-quality`, `data-cost`.
