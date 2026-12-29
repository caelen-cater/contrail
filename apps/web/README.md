# Web sender

The page people get when they scan the QR code on a display (`/c/<deviceId>?r=...#k=...`) or open a relay's address and type the code. TypeScript and Vite, with no framework, on top of [`@contrail/sdk`](../../sdk/js).

```bash
bun run dev           # http://127.0.0.1:5273
bun run test          # code entry, wording, state
bun run test:browser  # the whole page in Chromium, against the mock, under a strict policy
bun run build         # dist/, with addresses from the root and hashed names
```

`core/build-wasm.sh` makes the WebAssembly package that the real client needs. Until it has run, `dev` uses the mock, and a build runs but tells people that part of the page did not load. `tsc` needs the package for its types.

`/send` is the start page as well, for a site that has `/` for itself. `/send#code=K7QM2X` starts with that code and goes on as if somebody had typed it: no box is shown for it, only the way to the display. The code can be written with a gap or a hyphen, and it leaves the address at once.

A scanned link leaves the address at once as well, key and all: what stays is `/c/<deviceId>`. The tab keeps the link (`sessionStorage`, `contrail.ways`) until the display remembers the browser, so a reload still finds a display that asks nobody or has not said yes yet, and the history and a screenshot never have the key. A reload after a typed code that the display has not answered goes back to the box for codes: a code is good for one try.

The build needs `bun` on the path and two folders besides its own: `site/` and `sky/` (see "Sky").

## Files

| File | What it is |
| --- | --- |
| `src/contrail/` | The parts of the SDK that this page uses, one line each. The code is in `sdk/js/src`: `api.ts` is the interface and all that the rest of the page knows, `client.ts` the real client, `mock.ts` a make-believe display for development and tests |
| `src/app.ts` | Everything the page can do, without a page |
| `src/state.ts` | The state, and which scene it means |
| `src/words.ts` | Every sentence, with one entry for each reason that something can fail |
| `src/code.ts` | Reading a typed code, and knowing when it is complete |
| `src/ui/` | The page: `view.ts` puts it together, `code-field.ts` is the line a code is typed on, `tv.ts` the picture of the display, `panels.ts` the controls for each scene, `sky.ts` the still and the live sky, `code-text.ts` a code set as the display sets it |
| `src/styles/` | `send.css` is the whole look, on the tokens in `design/`. `sky.css` is the sky and `type.css` the font files. `main.css` and `fonts.css` are the first design, which the desktop app still imports |

## Working on it

`?mock=<scenario>` picks what the make-believe display does, and `&pace=0.2` makes it five times as fast. `SCENARIOS` in `sdk/js/src/mock.ts` lists them. Every failure reason is a scenario too: `/c/mfrggzdfmztwq2lknnwg?mock=declined#k=3q2-7wAAAAAAAAAAAAAAAA`. The make-believe code is `K7 4M9X` and the number is `47`. Builds for people leave the mock out. `vite build --mode mock` keeps it in.

- Words like "relay", "pairing", "peer", "session" and "WebRTC" never appear on the page. A test looks for them.
- A card has one teal button at most. Besides it, teal is the light at the head of a trail.
- Animate only `transform` and `opacity`, and nothing for people who asked for less motion.
- Look for features. The user agent only gives this browser its name on displays.

## The look

The page is the landing page's next moment (`site/`), and the two are made to be one thing: the visitor's sky fills the window, the mark is in the same corner, and a code typed there stands in the same place here while everything else changes.

There are two grounds.

- **The sky** has the way to a display written on it, as the landing page writes it: one small label, the code in the display's own type, the line it stands on, one sentence. While a display is being found the label says so and a light goes along the line, which is the trail of that way. A code that came with the address and a scanned link begin here, without a box. The displays this browser knows are slips of paper under the code.
- **One card** holds everything that happens at a display: what to show, the wait for a yes, the two digits, the remote. It is low on a phone, where a thumb is, and on a wide window it stands where the code stood. It is paper in the light scheme and ink in the dark one, whatever the hour of the sky.

A thin picture of the display is on the card only when there is something to match against the real one: the question it asks (with the name it shows and the place for its two digits), and what this browser has put on it. Its sky is the page's sky.

| Scene (`state.ts`) | Ground | What leads |
| --- | --- | --- |
| `code` | sky | the line to type on, and known displays under it |
| `code` while a code is tried, `ready` before the display has answered | sky | "Finding the display", the code if there is one, the light on the line, Cancel after a second |
| `ready` | card | one teal button for the best source, the others as small tiles |
| `away` | card | that the connection dropped, also while the display was asking, the trail while it is made again, Use another display |
| `choosing`, `queue`, `sending` | card | the sentence, a trail, Cancel |
| `approve`, `number` | card | the display with its question, and the two places to type in |
| `address` | card | the box for an address |
| `replace` | card | the question, Replace it |
| `mirror` | card | what the display shows, Stop sharing and Pause, sound if a tab sends it |
| `remote` | card | what plays, position, play, sound, Stop, and what else can be shown |
| `trouble` | card | what went wrong, what to do next |

## Sky

The page has the display's own sky (`sky/`, with the scene of the home screen on it), looking out over the bay at the visitor's hour. The weather over it is always the same quiet one, some small clouds and next to nothing over them, because words stand there (`WEATHER` in `src/ui/sky.ts`). Nobody is asked for it.

`skies/` has its first pictures: five hours in two shapes, taken from that sky by the tool of the home screen (`tools/skies.mjs` says how). A computer that cannot draw the living sky sees nothing else. `site/shared.ts` puts them, the living sky, the type and the small script that picks the sky of this hour into the build, under names that change when they do, and `vite.config.ts` runs it.

- The sky's colours are in the stylesheet. Its picture is named once the client is in (`has-sky`), or from the start in a browser that notes it has had that picture.
- The live scene is fetched only on the code and on the choice of what to show, after the page has been still for a moment. It stops while something is picked, sent or shared, and when the page is not seen. A cast never shares the computer with it.
- It takes over from the picture some seconds after it was asked for, and gives way to it again when the graphics card is lost or too slow.
- It never starts for people who asked for less motion or less data, on a computer with little memory or two cores, or where the graphics are drawn in software (`canPaint` in `site/src/wear.ts`, the same rule as on the landing page). `?live=0` keeps the still, `?live=1` forces the scene, `?sky=dusk` picks an hour.
- Between the sky and the words lies some air (`site/src/veil.css`, and what `src/styles/sky.css` adds to it): soft light over the whole width that deepens the blue and leaves white white, a quiet place behind the lines of words, and a haze at the foot of the low light, where clouds stand dark.
- What stands on the sky takes its ink from the hour (`data-sky`, `data-code`, `data-foot`, as on the landing page), and the hour is looked at again every minute (`site/src/wear.ts`), with the live sky or without it: a page left open through an afternoon changes its picture, its ink and the colour of the browser around it. Not during a cast.
- `test/browser.mjs` measures what stands on the sky against pictures of it: every still sky in five window sizes, where every letter has to stand at 4.5 to what is behind it, and the living sky with the clock set to six hours of a winter day. There a cloud may drift under a word, so the middle of each text has to stand at 4.5 and its faintest twentieth at 3. What is measured is the place of the letters and not the whole line, where a white trail further along would count as ink.

## Type

The landing page's cut of Mona Sans ("Contrail Sans", `site/tools/font.py`, 65 KB) for everything, the whole of Mona Sans for letters that the cut does not have, and Mona Sans Mono for the box that takes an address. The whole typeface is 308 KB, and `unicode-range` keeps it away from everybody whose display has an English name.

- A code is set as the display sets it: capitals of the wide cut (`font-stretch: 112%`, weight 640, figures of one width), and between the two groups a short trail with a teal light at its head. `code-text.ts` makes it as large as its place allows by measuring it, because no two letters are as wide as each other. The gap is still a space in the text.
- The line to type a code on is a plain text box in the same type. The trail over its gap belongs to a copy of the code that lies on top of it with its letters unseen.
- The two digits of the number each stand in a place of their own, and the box to type them in lies over both and shows nothing itself.
- The figures of one width have a barred nought and a 1 with a foot. They are right for a code, which has neither, and wrong for a clock, so times use the ordinary figures.
- The optical size is named in the stylesheet wherever type is large. WebKit on Linux does not pick it by itself.

Type and picture must not queue in front of the part that reaches the display. So the page starts in the system's type on the sky's plain colours, and `main.ts` lets the stylesheet name both once that part is in (`has-type`, `has-sky`). A browser that has had them, here or on the landing page, shows them from the first picture. The client and its WebAssembly are both asked for at the first line of `main.ts`, and no longer one after the other. They are not asked for from the head of the page: there they share the line with the stylesheet and the script, and the first picture came 60 ms later on a slow phone.

## Headers

The page works under this policy, which the relay should send:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' https: data: blob:; media-src 'self' blob:; connect-src 'self' https: wss:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

A relay on plain HTTP has to add `http: ws:` to `connect-src`. Links to `/c/` should also get `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`. If the relay sends a `Permissions-Policy`, it has to leave `display-capture`, `camera` and `screen-wake-lock` to `self`.
