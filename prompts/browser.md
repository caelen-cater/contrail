# JavaScript SDK, web component and browser extensions

## Before you start

Contrail is an open source casting system. Anyone can put a screen, a video or a file on any display, on the same network or over the internet. The protocol, a shared Rust core, a self-hosted relay, a Linux receiver and a web sender exist and are tested. You add to that.

Read these first, in this order:

1. `README.md`: how to run what exists. Run it, so that you have seen a cast.
2. `docs/ARCHITECTURE.md`: the overview.
3. `spec/PROTOCOL.md`: the contract.
4. `docs/DECISIONS.md`: why things are the way they are.
5. `core/README.md`: the engine and its bindings.

6. `apps/web/src/contrail/`: the client that the web sender uses today. `api.ts` is the interface, `client.ts` the implementation over the WebAssembly core, `driver.ts` the link to sockets, `rtc.ts` the media, `capture.ts` the screen picker. It was written to become the SDK.

## What to build

You own `sdk/js/` and `apps/extension/`.

**1. `sdk/js/`, published as `@contrail/sdk`.** Move `apps/web/src/contrail/` there and make the web sender import it. After the move the web sender's tests and `e2e/` must pass unchanged. That move is the only change you may make in `apps/web/`.

- The API is the one in `docs/ARCHITECTURE.md`: `new Contrail({ relay })`, `on('device')`, `discover()`, `pair(link)`, `pairCode(code)`, `connect(device)`, and on a session `cast`, `mirror`, `castFile`, `on('status')`. Keep the closed set of failure reasons. A browser cannot browse the local network, so `discover()` yields known displays there and says so in its documentation.
- Works in Chrome, Edge, Firefox and Safari, from a bundler and from a plain `<script type="module">`. Types included. No runtime dependencies. The page's own Content Security Policy needs `'wasm-unsafe-eval'` and `connect-src` for the relay: document both.
- The WebAssembly loads on first use, not on import.
- Storage is injectable, because the extension has no `localStorage`.

**2. `<contrail-button>`**, a web component in the same package. A developer adds one tag and one attribute:

```html
<contrail-button src="https://example.org/film.mp4" title="Film"></contrail-button>
```

- It shows our icon, opens a small panel to pick a known display or type a code, handles approval, and becomes a remote control while casting. With `for="video-id"` it takes over from a `<video>`: it starts on the display at the same position, and the page's player follows and controls it.
- Everything in it can be restyled through CSS custom properties and `::part`. Accessible with a keyboard and a screen reader. Events for everything.
- Measure it: under 15 KB compressed before the WebAssembly loads.

**3. `apps/extension/`**: one code base for Chrome, Edge and Firefox, Manifest V3.

- Send this tab, a window, the screen, a link on the page, or the video on the page.
- Chrome and Edge: the tab without a picker. `action.onClicked` in the service worker calls `tabCapture.getMediaStreamId({ targetTabId })`, and an offscreen document (reasons `USER_MEDIA`, `DISPLAY_MEDIA`, `WEB_RTC`) turns it into a stream with `getUserMedia`. Play the captured sound back through an `AudioContext`, or the tab goes silent. Windows and screens need a visible extension page, because `getDisplayMedia` needs a click there.
- The service worker is stopped after 30 seconds without events. Keep the link and the media in the offscreen document. Text pings every 20 seconds are allowed by the protocol.
- Firefox has no offscreen documents, no `tabCapture` and no sound in `getDisplayMedia`. Run capture and WebRTC in an extension tab. Its default policy upgrades `ws:` to `wss:`. New add-ons have to declare `data_collection_permissions`.
- The policy for WebAssembly is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- Ask for as few permissions as possible, and for hosts only when needed.

Chrome asks people before a public page reaches the local network (fetch since version 142, WebSocket since 147). WebRTC was not covered at the end of 2026, but a flag for it exists. When it is, a refused permission is silent: no error and no candidate pairs. Check whether that has changed, and turn the silence into words with a time limit of your own.

## Parts of the spec that apply

Sections 5.2, 5.4 and 8 to 13. The core does most of it. Section 14 matters for the SDK: what an old page does with a new display.

## How to test

```bash
bun install && core/build-wasm.sh
bun spec/conformance/src/main.ts sender        # a pretend display that checks what your sender does
cd e2e && bun src/run.ts                       # a relay, a receiver and real browsers
```

Load the extension in the Chromium that Playwright installs (`--load-extension`, `channel: 'chromium'`) and extend `e2e/` with it: tab, screen, link and page video, each checked by the pictures that the receiver decodes.

## Done means

- The web sender runs on `sdk/js` and all existing tests pass.
- A page with three lines of code casts a film, a page with one tag does the same, and both are in `sdk/js/examples` and in a test.
- The extension casts a tab from Chrome and from Firefox to the Linux receiver, in an automated test for Chrome and by hand for Firefox.
- `bun spec/conformance/src/main.ts sender` passes against the SDK and the extension.
- The SDK's README gets a developer from nothing to a cast in five minutes. Someone who has not seen the project has followed it.

## Rules

- The protocol is in the core. Do not write your own version of any of it: no CBOR, no Noise, no pairing maths, no session rules. If the core lacks something, propose it in a pull request that touches only `core/` and `spec/`, with the conformance suite passing.
- License everything Apache-2.0. Do not copy, link or bundle GPL, LGPL or AGPL code. MIT, BSD, ISC, MPL-2.0 and OFL are fine. Keep their notices.
- Colours, type and spacing come from `design/tokens.json`. The brand colours are not final, so generate your platform's constants from that file at build time and never type a colour by hand.
- Use our icon (`design/icons`) and our words ("Send to Contrail"). Never Google's cast icon, never the Chromecast name in our own UI.
- Words people see follow the web sender (`apps/web/src/words.ts`): what went wrong, then what to do next. "Relay", "peer", "pairing" and "session" never appear.
- Protected video (Netflix, Disney+) cannot be cast by anyone outside those deals. Say so in the UI instead of showing a black screen.
- Keep the relay host in settings. `contrail.sh` is the default and may not be live yet, so test against a local relay.
- No accounts and no sign-in.
- British spelling, no em dashes. Comments only where the code would surprise someone.
- Commit and push after every change that works.
- Only say something works if you ran it. List what you could not test, and how to check it.
- Do not touch `spec/`, `core/`, `relay/`, `apps/receiver-linux/` or other apps. One exception: `relay/bun/Dockerfile` names every workspace folder. Add `COPY sdk/js/package.json sdk/js/` to its `dependencies` stage and `COPY sdk/js sdk/js` to `web-build`, and check that `docker build -f relay/bun/Dockerfile -t contrail-relay .` still works.
