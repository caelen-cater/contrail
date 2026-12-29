# Receiver UI

The part of a receiver people look at. Plain HTML, CSS and JavaScript modules, no build step, no framework. The receiver serves this folder to its own web view from `http://127.0.0.1:<port>/ui/` and pushes state to it.

It has to run on a Raspberry Pi Zero 2 W (four slow cores, 512 MB, WebKit), all day:

- In the shared parts, animate only `transform` and `opacity`. No filters, no blend modes, no video. The prompt's bar counts down in steps of a second and does not glide: on a display whose processor draws every frame, a bar that glided for a minute kept more than two cores busy.
- An idle home screen must be nearly free: no animation may run all the time at full frame rate. A screen that draws its own picture, as the sky does on a canvas, has to find out whether frames are cheap on this display and keep still where they are not. `screens/sky/README.md` says how the sky does it, and what it measured.
- Move the still parts by a few pixels every minute or so, to protect OLED and plasma screens. `lib/runtime.js` does this for elements marked `data-drift`, over four seconds. A screen that has found frames to be dear sets `data-dear` on the root element, and the move is then one step.
- Everything is served from the receiver itself, so size costs time to read and compile, not to fetch. The shared parts are about 31 KB as written. The sky, the heaviest screen, is about 245 KB of script and style before its first picture, and fetches 33 KB more only on a display that needs it (rain and snow, the moon's map, a sky without WebGL). The board is 30 KB and the chart 44 KB. Keep a new screen nearer the last two.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page the web view opens |
| `lib/runtime.js` | Connects to the receiver, picks the screen, runs transitions, shows the approval prompt and the corner code |
| `lib/shared.css` | Styles for the shared parts |
| `lib/qr.js` | Turns the QR matrix into an SVG path: squares (`qrSvg`) for the small corner code, short trails (`qrTrails`) for a home screen |
| `screens/<id>/screen.js`, `screen.css` | One home screen |
| `preview.html` | Any screen in any state, without a receiver. It has to come from a server: `python3 -m http.server -b 127.0.0.1` in this folder |

Colours, type, spacing and motion come from `design/tokens.css`, served at `/ui/design/`. A screen may add colours of its own, as custom properties at the top of its stylesheet.

Everything is set in Mona Sans, and what is copied letter by letter (a code, an address with a port) in its wide cut or in Mona Sans Mono. The font is variable, and its optical size would follow the size in pixels, which differs from one display to the next: `lib/shared.css` pins three cuts instead, `--cut-label`, `--cut-text` and `--cut-display`, to use with `font-variation-settings`. Mona Sans Mono needs `font-variant-ligatures: none`, or it joins the characters of an address.

The shared parts (the prompt, the corner code, the notice) are panes of smoked glass: `--glass`, `--glass-ink`, `--glass-soft`, `--glass-hair` and the rest in `lib/shared.css`. They stand over video, so their tint is opaque and nothing is blurred. `codeElement(code)` from `lib/runtime.js` writes a code as every screen shows it: each group a `.code-group`, with a `.code-dash` between two groups, which is a short trail with an teal dot at its head.

## A home screen

`screens/<id>/screen.js` has a default export:

```js
export default {
  id: 'sky',
  name: 'Sky',
  // Builds the screen inside `root`, which fills the display. Returns the instance.
  mount(root, state) {
    return {
      update(state) {},          // new state, called on every change
      async depart(cast) {},     // a cast is starting. Resolve when the display is fully black
      async arrive(state) {},    // the cast is over. Starts from black. Resolve when the screen is back
      unmount() {},
      namesTheCast: false,       // true when `depart` shows who is sharing. The shared label then waits
    }
  },
}
```

A new screen starts black, and `arrive` is always called to bring it in. While a cast is on, the screen is out of the layout (`display: none`) and measures zero, so measure in `arrive` and not in `mount`. It is back in the layout, behind the black, just before `arrive`.

`depart` takes about `--motion-depart` (520 ms) and `arrive` about `--motion-arrive` (620 ms). `depart` must end on solid black, because the video takes over from there. Both must cope with being called in quick succession and while the other is running: jump to the end state.

`screen.css` is loaded with the screen. Prefix every selector with `.screen-<id>`. The one exception is the shared notice: a screen whose code is in the usual place of the notice moves it with `:root[data-phase="home"] #screen:has(> .screen-<id>) ~ #notice`.

In WebKitGTK, a canvas with its own `will-change` can come back empty after it has been hidden. Put `will-change` on its parent.

## State

The receiver sends the whole state every time. Unknown keys must be ignored.

```js
{
  name: 'Kitchen TV',
  layer: 'full',                       // 'full': our home screen. 'overlay': someone else's page is underneath
  screen: 'sky',
  phase: 'home',                       // 'home', 'starting', 'live', 'ending'
  pairing: {
    code: ['K7', '4M9X'],              // null when typed codes are off or refused for now
    site: 'contrail.sh',               // where to type it. null without a relay
    url: 'https://contrail.sh/c/...',  // null without a relay
    qr: { size: 33, rows: ['1011...', ...] },   // null without a relay
    problem: null,                     // or 'offline' (no relay), 'locked' (too many wrong codes), 'connecting'
  },
  video: 'below',                      // 'below': the video is under this page. 'above': it covers the page
  cast: null,                          // or { mode: 'mirror', title: null, by: "Sam's laptop", state: 'connecting', sound: false }
  approval: null,                      // or { id, name, kind, method: 'screen' | 'number', number: '47', expiresAt, waiting: 0 }
  overlay: { show: false, corner: 'bottom-right', size: 'medium' },   // the small code, over a page or a cast
  notice: null,                        // or { tone: 'info' | 'problem', text: '...' }
  input: true,                         // whether anyone can press a button on this display
  clock: { hour12: false },            // how this display writes the time. {} when its owner has not said: go by the language of the page
  show: {                              // what the owner wants to see on the home screen. Left out, or with a key left out: as written here
    name: true,                        // the display's name
    clock: true,
    date: false,
    weather: 'simple',                 // 'off', 'simple' (a picture of the sky and the temperature) or 'detailed' (also the sky in words, today's high and low, and the place)
    card: 'tall',                      // the card with the QR code and the code: 'tall' (the code under the QR code) or 'wide' (the code beside it)
    view: 'turns',                     // where the sky is seen from: 'ground' (a hill over a bay), 'above' (over the clouds) or 'turns' (each for half an hour). Left out: 'ground'
  },
  place: null,                         // or { name: 'Chicago', lat: 41.88, lon: -87.63 }: where the display is, once its owner has said.
                                       // The name is '' when they gave only numbers. Two decimals, never more
  weather: null,                       // or what it is like outside there, see below
  lite: false,                         // true on a computer that cannot draw the living sky: 1 GB of memory or less, a Raspberry Pi, or no graphics card. Show finished pictures
  hour: undefined,                     // forces the time of day in previews, such as 19.5
  motion: undefined,                   // 'full', 'calm' or 'still': how much a screen that draws its own picture may move. Left out, the screen finds out
}
```

`weather` is null until the owner has named a place, while the home screen shows no weather (`show.weather` is `off`, or it is not the sky), for the moment between a new place and the first answer about it, and whenever the last answer is more than two hours old. It changes about every 15 minutes:

```js
{
  code: 2,                             // WMO weather code: 0 clear, 1 to 3 more and more cloud, 45 and 48 fog, 51 to 67 drizzle and rain,
                                       // 71 to 77 snow, 80 to 86 showers, 95 to 99 thunder
  isDay: true,
  temp: 18.4, unit: 'C',               // or 'F'. Already in that unit, and so are high and low
  high: 21.3, low: 12,                 // today. Either may be missing
  cloud: 55,                           // per cent of the sky that is covered
  sky: { low: 40, mid: 0, high: 30, sight: 24000, depth: 0 },   // the same up to 3 km, up to 8 km and above, how far one sees and how deep snow lies, in metres
  wind: { speed: 14, from: 240 },      // km/h, and the direction it comes from in degrees (270 is from the west)
  sunrise: '07:14', sunset: '16:23',   // today, by the clocks of the place and with 24 hours. Missing on a day without a sunrise, as in the polar night
  at: 1798090000000,                   // when it was measured, Unix milliseconds
}
```

What is missing has no key. The receiver gets all of it from Open-Meteo (`crates/display/src/weather.rs`), and the page asks nobody.

A screen that shows the sky uses `place` for where the sun and the moon are. Without one it goes by the time zone, which is rough.

`hour` is an hour of a model day, with the sun up from 6.1 to 18.9, whatever the season or the place.

`show` is what the owner chose, on the settings page or with `contrail-receiver set home.show_name off`. `show.weather` says how much of the weather they want to see, and not whether there is any: `weather` is null all the same until they name a place. A screen without a clock, without weather and with one shape of card, as the board and the chart are, goes by `show.name` alone. What is hidden leaves no hole: the rest closes up.

`code` and `qr` are null when `problem` is `offline` or `connecting`, and `code` is null when it is `locked`. `site` is null on a display that works without the internet: the words are then "Scan this with the Contrail app, on the same network".

A home screen must show the code in two groups, readable from five metres on a 40-inch display, and the QR code, dark on light with a quiet zone of four modules. It must also show the site to open, the receiver's name unless its owner has hidden it (`show.name`), and what is wrong when `pairing.problem` is set: those may be smaller, and read from about three metres. The words that explain it are "Scan this, or go to `contrail.sh` and type the code", or shorter where the code follows straight after: "Go to `contrail.sh` and enter". Words like "pairing", "relay" and "peer" stay out of the UI.

The page answers with actions: `{ type: 'shown', what: 'home' | 'black' | 'cast' }` after every transition, and `{ type: 'approve', id, allow, remember }` from the prompt. The receiver puts the video in place only while the page says `black`.

The approval prompt, the corner code and the notice are shared, and live above every screen. The corner code hides while the prompt is up, and the notice moves to the foot of the display when the corner code stands at the top.
