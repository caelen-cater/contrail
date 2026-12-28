# Web sender

The page people get when they scan the QR code on a display (`/c/<deviceId>?r=...#k=...`) or open a relay's address and type the code. TypeScript and Vite, with no framework, on top of [`@contrail/sdk`](../../sdk/js).

```bash
bun run dev           # http://127.0.0.1:5273
bun run test          # code entry, wording, state
bun run test:browser  # the whole page in Chromium, against the mock, under a strict policy
bun run build         # dist/, with addresses from the root and hashed names
```

`core/build-wasm.sh` makes the WebAssembly package that the real client needs. Until it has run, `dev` uses the mock, and a build runs but tells people that part of the page did not load. `tsc` needs the package for its types.

`/send` is the start page as well, for a site that has `/` for itself. `/send#code=K7QM2X` starts with that code and goes on as if somebody had typed it. The code can be written with a gap or a hyphen, and it leaves the address at once.

## Files

| File | What it is |
| --- | --- |
| `src/contrail/` | The parts of the SDK that this page uses, one line each. The code is in `sdk/js/src`: `api.ts` is the interface and all that the rest of the page knows, `client.ts` the real client, `mock.ts` a make-believe display for development and tests |
| `src/app.ts` | Everything the page can do, without a page |
| `src/state.ts` | The state, and which scene it means |
| `src/words.ts` | Every sentence, with one entry for each reason that something can fail |
| `src/code.ts` | Reading a typed code, and knowing when it is complete |
| `src/ui/` | The page: `view.ts` puts it together, `tv.ts` is the picture of the display, `panels.ts` the controls for each scene, `code-text.ts` a code set as the display sets it |
| `src/styles/` | `main.css` is the whole look, on the tokens in `design/`. `fonts.css` names the two font files |

## Working on it

`?mock=<scenario>` picks what the make-believe display does, and `&pace=0.2` makes it five times as fast. `SCENARIOS` in `sdk/js/src/mock.ts` lists them. Every failure reason is a scenario too: `/c/mfrggzdfmztwq2lknnwg?mock=declined#k=3q2-7wAAAAAAAAAAAAAAAA`. The make-believe code is `K7 4M9X` and the number is `47`. Builds for people leave the mock out. `vite build --mode mock` keeps it in.

- The picture of the display is always there and shows what the real one shows, so that the two can be matched at a glance.
- Words like "relay", "pairing", "peer", "session" and "WebRTC" never appear on the page. A test looks for them.
- The big button is the only teal button, and Stop is the only red one. Besides it, teal is the light at the head of a trail and the line that is being typed on.
- Animate only `transform` and `opacity`, and nothing for people who asked for less motion.
- Look for features. The user agent only gives this browser its name on displays.

## Type

Mona Sans for everything, and Mona Sans Mono for the two boxes that take an address. Both files come from `design/fonts` as they are: the licence does not let a changed copy keep the name, so nothing here subsets them.

- A code is set as the display sets it: capitals of the wide cut (`font-stretch: 112%`, weight 640, figures of one width), and between the two groups a short trail with an teal light at its head. `code-text.ts` makes one, and makes it as large as its place allows by measuring it, because no two letters are as wide as each other. The gap is still a space in the text.
- The box to type a code in is a plain text box in the same type. The trail over its gap belongs to a copy of the code that lies on top of it with its letters unseen.
- The two digits of the number each stand in a place of their own, and the box to type them in lies over both and shows nothing itself.
- Names of displays and of this browser are in the wide cut too.
- The figures of one width have a barred nought and a 1 with a foot. They are right for a code, which has neither, and wrong for a clock, so times use the ordinary figures.
- The optical size is named in the stylesheet wherever type is set. Most browsers pick it from the size of the type. WebKit on Linux does not, and sets everything in the cut for the smallest sizes.

The text font is 308 KB, two thirds of what a first visit loads, and the part that reaches the display must not queue behind it. So the page starts in the system's type, and `main.ts` lets the stylesheet name the typeface once that part is in (`has-type` on the root element). A browser that has loaded the font before has it at hand, and shows it from the first picture. There is no preload: it made the page and the core later on slow lines and never brought the font in before the first picture.

## Headers

The page works under this policy, which the relay should send:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self' https: wss:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

A relay on plain HTTP has to add `http: ws:` to `connect-src`. Links to `/c/` should also get `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`. If the relay sends a `Permissions-Policy`, it has to leave `display-capture`, `camera` and `screen-wake-lock` to `self`.
