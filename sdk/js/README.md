# @contrail/sdk

Put a video, a file or a screen on a [Contrail](https://github.com/caelen-cater/contrail) display, from a web page. One tag for a button that does it all, or a small library for a page with ideas of its own. No dependencies, no account, no tracking.

```html
<script type="module" src="/contrail/button.js"></script>

<contrail-button src="https://example.org/film.mp4" title="Film"></contrail-button>
```

## Five minutes to a film on a display

You need a display. A Linux computer that runs the [receiver](https://github.com/caelen-cater/contrail#try-it) is one.

**1. Get the package.** It is not on npm yet. In a copy of the repository, with [Bun](https://bun.sh) 1.4, [Node](https://nodejs.org) 22 and [Rust](https://rustup.rs) installed, or newer ones:

```bash
rustup target add wasm32-unknown-unknown
bun install && core/build-wasm.sh && node sdk/js/scripts/build.mjs
```

That makes `sdk/js/dist`, which is the package. In a project with a bundler, run `npm install --install-links <the repository>/sdk/js/dist`. Without one, copy the folder to where your page is served, here as `/contrail/`.

**2. Make a page.**

```html
<!doctype html>
<title>My film</title>
<script type="module" src="/contrail/button.js"></script>
<contrail-button title="Flower"
  src="https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4"></contrail-button>
```

**3. Serve it**, for example with `python3 -m http.server`, open it, press the button and type the code. The display asks once whether to let this browser in. Then the film plays there, and the button is its remote control.

The display opens the film by itself. So the address has to work from there, and one with `localhost` in it does not.

The two find each other through `contrail.sh`. With [a relay of your own](https://github.com/caelen-cater/contrail#with-a-relay-of-your-own), the button needs the address that the display shows next to its code, such as `relay="https://192.168.1.5:8443"`. If that relay made its own certificate, open its address in the same browser once and go past the warning.

## The button

| Attribute | |
| --- | --- |
| `src` | What to play: an address that leads straight to a video, a picture, music or an HLS stream |
| `for` | The `id` of a `<video>` or `<audio>` in the page. Then `src` can be left out |
| `title`, `poster` | Shown on the display. Without them, those of the player or the title of the page |
| `type` | Such as `video/mp4`. The display finds out by itself without it |
| `relay` | The host that codes are looked up on. `contrail.sh` without it |

Whatever is inside the tag takes the place of "Send to Contrail".

**With a player.** `<contrail-button for="film">` starts on the display where the player is. After that the player plays along without sound: its controls act on the display, and it follows whatever anybody else does there. Any player that is built on a `<video>` works. One that loads a stream piece by piece does not know the address of its film, so give the button that one as `src`.

Protected video (Netflix, Disney+ and others) cannot be sent anywhere, by anyone outside those deals. The button says so.

**From a script.**

```js
const button = document.querySelector('contrail-button')
button.addEventListener('cast', ({ detail }) => console.log(`${detail.media.title} is on ${detail.device.name}`))
```

| Event | `detail` | |
| --- | --- | --- |
| `open`, `close` | | The panel |
| `statechange` | `{ state }` | `idle`, `connecting`, `waiting` (for a person), `casting` or `failed`. The `state` attribute says the same, for CSS. It is not there before the first change, so that a page rendered on a server stays as it was sent |
| `cast` | `{ device, media }` | It is on the display |
| `status` | `Status` | At every change on the display, whoever made it |
| `end` | `CastEnd` | It is not there any more, and `reason` says why |
| `failure` | `ContrailError` | Something did not work. The panel has said so already. After a wrong code or number the state stays as it is, because the person can type another |

They do not bubble, like those of a `<video>`. `button.open()`, `close()`, `toggle()` and `stop()` do what they say, `button.session` is the connection while there is one, and `button.contrail` is the sender behind it, which you can set to one of your own.

**Its look.** It is light, and dark where the page says it can be (`color-scheme: light dark`). It is set in the system's type, or in Mona Sans where the page has that. `font-family` and `font-size` on the element change both, and everything else follows the size. The rest has properties and parts:

```css
contrail-button {
  font-family: inherit;
  --contrail-accent: #b4381f;
  --contrail-on-accent: white;
  --contrail-button-corner: 999px;
}
contrail-button::part(button) { text-transform: uppercase }
contrail-button[state="casting"] { outline: 2px solid }
```

| Property | |
| --- | --- |
| `--contrail-paper`, `--contrail-text`, `--contrail-soft`, `--contrail-line` | The panel, its text, its quieter text and its lines |
| `--contrail-accent`, `--contrail-on-accent` | The main button and the light, and text on it |
| `--contrail-problem`, `--contrail-stop` | A message about a wrong code, and the square in Stop |
| `--contrail-radius`, `--contrail-corner`, `--contrail-shadow`, `--contrail-width` | The corners of the panel, those of what is in it, its shadow and its width |
| `--contrail-button-background`, `-text`, `-line`, `-accent`, `-corner` | The button on the page. Without them it looks like the panel |

Parts: `button`, `icon`, `label`, `panel`, `heading`, `body`, `note`, `close`, `displays`, `display`, `code`, `problem`, `main`, `secondary`, `progress`, `number`, `seek`, `time`, `play`, `jump`, `mute`, `volume`, `stop`.

It weighs 15 KB compressed. The first click loads another 12 KB and the engine, a WebAssembly file of 143 KB, or 117 KB with Brotli.

## The library

```js
import { Contrail } from '@contrail/sdk'

const contrail = new Contrail()                      // or { relay: 'contrail.example.org' }
const device = await contrail.pairCode('K7 4M9X')    // or contrail.pair(link), from the QR code
const session = await contrail.connect(device)
await session.cast({ url: 'https://example.org/film.mp4', title: 'Film' })

session.on('status', ({ state, media }) => console.log(state, media?.position))
session.on('end', ({ reason, error }) => console.log(reason, error?.reason))
await session.pause()
```

- **Something else to show.** `session.castFile(file)` plays a file from this computer, and `session.mirror(stream)` shows any `MediaStream`: `(await captureScreen()).stream`, a camera, or a canvas.
- **Coming back.** A display that has let this browser in is in `contrail.devices`, and `connect` needs no code for it.
- **Being let in.** `connect` resolves once the display has answered. It may still have to ask somebody. `cast` waits for that, `session.approval` and `on('approval')` say how it stands, and with `method: 'number'` the display shows two digits for `session.answer('47')`.
- **Somebody else is showing something.** `cast` rejects with `busy`. `error.details` has the name of the `owner`, and the `sid` to pass as `{ takeover: sid }` once the person has agreed to replace it.
- **What becomes of it.** `cast` resolves when the display has taken the address, which is before it has opened it. An address that it cannot open or play then comes as an `end` whose `reason` is `error`, and `error.reason` says why. Every cast has one `end`: the film was over (`ended`), something else took its place (`replaced`), or somebody stopped it.
- **When the page closes**, a cast from an address goes on. A mirror and a file end.

`discover()` and `on('device')` say which displays there are. **A browser cannot look around on the local network**, so there these are only the ones that have let it in before, whether or not they are switched on.

Every call that fails rejects with a `ContrailError`. Its `reason` is one of a closed set, each with a sentence in [`error.ts`](src/error.ts), so a page can have words of its own for all of them:

```js
try {
  await contrail.pairCode(code)
} catch (error) {
  if (error.reason === 'bad_code') ask('Look at the display again. The code may have changed.')
}
```

A wrong code costs the display one of the few guesses it allows. Call `pairCode` once for each time a person types one, and never try again by yourself.

[`api.ts`](src/api.ts) has every method and type, with what each does.

## What to know

**Content Security Policy.** The page needs `'wasm-unsafe-eval'` in `script-src`, and the relay in `connect-src`, next to wherever the package is served from:

```
script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://contrail.sh wss://contrail.sh
```

The button needs nothing in `style-src`, and it works with Trusted Types. Without `'wasm-unsafe-eval'` it can send nothing. The console and the `failure` event then say why.

**Bundlers.** Vite and webpack find the WebAssembly file by themselves. esbuild does not: copy `node_modules/@contrail/sdk/contrail_wasm_bg.wasm` next to what it makes, or say where the file is with `new Contrail({ wasm: '/contrail_wasm_bg.wasm' })`.

**On a server** both can be imported, and do nothing.

**Storage.** The keys of this browser and of the displays it knows are in `localStorage`, and those of displays it only visits in `sessionStorage`. A private key among them never leaves the browser. Whoever runs scripts on your page can read them, and could cast in your visitors' names to displays that know them from your page. `new Contrail({ storage })` keeps them elsewhere: anything with `get(key)` and `set(key, value)`, promises or not, such as the storage of a browser extension.

**https.** A page on `https` can only use a relay on `https`. Sharing a screen needs an `https` page, or `localhost`.

**The local network.** Chrome asks the visitor once before a page from the internet may reach a relay on their own network. After a no, everything fails with `network_blocked`.

**Browsers.** Chrome and Edge 111, Firefox 115, Safari 16.4, and newer. Some people switch WebRTC off: they can still send an address, and only a screen or a file fails with `browser_too_old`.

**Trying it without a display.** `@contrail/sdk/mock` has a make-believe one, for development and tests. Its code is `K7 4M9X` and its number `47`:

```js
import { createMock } from '@contrail/sdk/mock'
button.contrail = await createMock('first')   // or 'number', 'busy', 'offline' and any other reason to fail
```

## Working on it

The rest of the repository uses the TypeScript in `src/` as it is. `dist/` is only for publishing.

```bash
bun run check           # types, and whether src/button/made.ts is up to date
bun run make            # made.ts, after a change in button.css, design/tokens.json or design/icons
bun run test            # logic, words, storage, a relay or a connection that breaks. Needs core/build-wasm.sh
bun run build           # dist/, which is the package, and what it weighs
bun run test:browser    # the button in a real browser. BROWSER=firefox or webkit, --pictures <folder>
bun run test:package    # the package in an empty project, installed as above, with and without bundlers
bun ../../e2e/src/sdk.ts   # the examples, with a relay and a receiver
```

| File | What it is |
| --- | --- |
| `src/api.ts`, `error.ts` | The interface, and every reason to fail |
| `src/contrail.ts` | What a page makes. It loads the rest when something needs it |
| `src/client.ts`, `driver.ts`, `rtc.ts` | The client over the engine, its sockets, and its video |
| `src/button/caster.ts` | Everything the button can do, without a page |
| `src/button/element.ts`, `panel.ts` | The element, and what is in its panel for each scene |
| `src/button/player.ts` | The page's own player while its film is on a display |
| `src/button/words.ts`, `troubles.ts` | Every sentence |

Licence: [Apache-2.0](https://github.com/caelen-cater/contrail/blob/main/LICENSE). `NOTICES.txt` in the package lists what is built into the engine.
