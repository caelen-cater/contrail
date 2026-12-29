# The site

The pages of contrail.sh: at the root the box for the code a display shows and, on one flight down to the ground, what Contrail is, and behind it five pages for reading. Plain HTML, CSS and TypeScript, built by Bun with no dependencies at run time.

```bash
bun run build          # dist/, with hashed names under /assets/, and what a first visit weighs
bun run dev            # builds, then serves dist/ at http://127.0.0.1:4400 as the hosted service would
bun run check          # types
bun run test           # the logic: the code box, the hours, what exists, the flight, the stars, samples, the status
bun run test:browser   # the built pages in a real browser, under the service's own policy
BROWSER=firefox bun run test:browser   # or webkit, after `npx playwright install --with-deps firefox`
```

`.github/workflows/site.yml` runs the last one in Chromium, Firefox and WebKit. None of them is Safari on a phone, which nobody has tried.

The hosted service serves this folder's `dist/` at `/` and the web sender at `/send`: `relay/cloudflare/tools/build.ts` puts the two together and stops if both have a file of the same name that is not the same file. So the icons are copied from `apps/web/public` when the site is built, and everything else here has a name of its own.

The landing page and the web sender are meant to be one thing, so they share what both show: the still skies, the live scene, the type and `first.ts`. `shared.ts` makes these for both builds under the same hashed names (`apps/web/vite.config.ts` runs it), so the step from one page to the other fetches nothing twice. A finished code stays where it was typed, its line becomes the trail of the way to the display, and the web sender begins with exactly that picture. `src/known.ts` lists the displays this browser knows under the code, from the storage that the web sender keeps on the same site.

## The idea

The landing page is one flight. The first screen is the edge of the world from very high, almost black, with the box for the code in it. Moving down the page is flying down: over the clouds in the last sun, through them, over the sea and the coast at dusk, over a town as its lamps come on, to one house with a lit window, in through that window, and to the display on the wall of its room, which shows its code, with the box for the code beside it once more. On the way the page says what Contrail is: what the name means, how it works (four lines, one lit at a time, beside a display and the page that sends), what can be sent, how it gets there, the sky a display shows while it waits, where it works today, and that it is open.

The world is the real one of the new sky (`sky/drafts`): `src/flight.json` holds the camera of every station in that world's metres, with the hour and the place the words leave free. `src/flight.ts` turns a place of the scroll into two stations and their share, and `src/stage.ts` is the seam behind which that is painted. Today `src/stills.ts` stands there: one still of every station, wide and tall (`stills/`), the next dissolving into the last with a little movement in depth. The living sky goes behind the same seam. The stills stay for visitors who asked for less motion, for weak devices, and until the engine is there.

The stills are drawn by the drafts themselves: `e2e/graphics/landing/make.mjs` writes a list of shots from `flight.json`, the film workflow draws them on a hosted Mac, and each PNG becomes a WebP in `stills/`. The room is graded to nightfall so that its display lights it, and the place of the display in that still stands in `flight.json` (`screen`), because the page lays the display's real face over it.

A display's face is set in hundredths of the screen's height, with the numbers of `apps/receiver-linux/ui/screens/sky/face/face.css`, so it is the real home screen at any size and not a picture of it.

## What works where: one file

`src/platforms.json` says what exists, whether it sends or is a display, how far it is (`today`, `testing` or `building`), one honest sentence about that (`note`), what it can do (`does`), its folder in the repository, how to build it today (`how`), and under `get` a download or store address once there is one. The two lines on the landing page that name what is being tested, and both lists on `/apps`, which say the rest, are made from it. An entry with a `get` shows that link, named by `getName`, and nothing else on the site has to change.

**To change a state, change that one word and build.** `today` is for what has been run for real on that system. What ran only in an emulator, a simulator, a container or CI is `testing`. The build stops if an entry names a folder that is not there, has no sentence, or uses a word the site does not use (`src/platforms.ts`, `problems`).

## Files

| File | What it is |
| --- | --- |
| `src/index.html`, `src/404.html` | The landing page, and the page for an address with nothing at it. `{{...}}` is filled in by `build.ts`, which also holds where each link leads |
| `src/pages/`, `src/pages.ts`, `src/paper.css` | The pages for reading, their titles, and their look |
| `src/reading.ts`, `src/status.ts`, `src/highlight.ts`, `src/lost.ts` | The copy button and the question to the service, the colours of samples, and the code box of the 404 page |
| `src/platforms.json`, `src/platforms.ts` | What exists, how far it is and how to build it, and the lists made from it |
| `src/land.css`, `src/site.css` | The look of the landing page, and of the 404 page, on `design/tokens.css` |
| `src/land.ts`, `src/ground.ts` | The landing page's script: the code, the flight, and the parts that move with the page (the story, the six things to send, the trail, the day of a display that waits) |
| `src/flight.json`, `src/flight.ts`, `src/stage.ts`, `src/stills.ts`, `stills/` | The flight: its stations and cameras, the place of the scroll as two stations and their share, the seam, and the stills behind it |
| `src/stars.ts` | The stars of the first screen, scattered at build time, never behind the words |
| `shared.ts` | The files that the web sender has too, under the names both builds give them |
| `src/hours.ts`, `src/wear.ts`, `src/first.ts` | Which still sky stands in for the live one at this hour, and which ink stands on it. `first.ts` runs before the first picture, and `wear.ts` looks at the clock again every minute, here and on the page that sends, and says whether this computer can paint the live sky |
| `src/veil.css` | The air between the first sky and the words on it, for both pages |
| `src/code-field.ts`, `src/code-logic.ts` | The code box, on `apps/web/src/code.ts`, so that both pages read a code the same way |
| `assets/` | The still skies and the type, kept in the repository so that a build needs neither a browser nor Python |
| `public/contrail-sky.jpg` | The picture other sites show beside a link, made by `tools/og.mjs` |
| `tools/serve.ts` | Serves `dist/` with the headers of `relay/core`, for looking and for the browser test |
| `tools/skies.mjs`, `tools/skies.py`, `tools/font.py`, `tools/og.mjs` | Make the skies, the type and the link picture. Run by hand when the scene, the font or the logo changes |
| `tools/shots.mjs`, `tools/contrast.mjs`, `tools/contrast.py` | Pictures of the page at many places of the scroll, and the contrast of every piece of text against the picture behind it |
| `tools/pages.mjs`, `tools/strip-contrast.mjs` | Pictures of the pages for reading, and the contrast of what stands in their strip of sky |

## What it holds to

- The code box is plain HTML and can be typed in before the page's script has loaded. An empty box shows a stroke that waits and, faintly, the shape of a code, which is a picture and not in the box. No picture of the flight is fetched before the box works.
- A whole link in the box is no code. The link from a display's QR code opens that display, and a link to the page that sends gives up its code (`linkIn` in `src/code-logic.ts`). While something in the box was refused, the arrow is off.
- A code goes by itself when it is complete. The service says how long its codes are (`codeLength` in `/.well-known/contrail`). Without that answer the arrow stays, because six characters may be the start of a longer code.
- Words stand where the picture is calm: deep sky, dark sea, dark land. That is done by aiming the cameras (`flight.json`), not by panels. A station can be made a little darker as a whole while words stand on it (`dim`), which is an exposure and has no edge. The words of a part come when its picture is nearly there and go before the next one comes.
- Scrolling is the visitor's: nothing snaps and nothing is taken over. While the page moves only transforms and opacities change. A part whose content fits the window is held still for a while (`position: sticky`), and where it does not fit, as on a phone, it is read as a page is.
- Pictures of the lower parts are fetched when the flight is two stations away, and those of the displays when they come near the window. A tall window gets the tall stills.
- Without scripts the page is the same parts one under the other, each on the colour of its hour, with the first screen drawn by the stylesheet. Sending itself needs scripts, and the page says so, with a plain link to `/send`.
- With `prefers-reduced-motion` the stills stand still and one is exchanged for the next, nothing is held, and the story is told whole.
- Nothing is asked of another host, there are no cookies, and nothing is inline: the page lives under the policy in `relay/core/src/web.ts`. The form is handled by the script, because that policy has `form-action 'none'`.
- The first screen (page, stylesheet, script and type) weighs under 150 KB compressed, and the build stops if it does not.

## The pages for reading

`/apps`, `/self-host`, `/developers`, `/privacy` and `/status`. Each is `src/pages/<name>.html`, set into `src/pages/frame.html`, and `src/pages.ts` holds its title and description. They are paper by day and the night's ink in the dark, with a strip of the sky along the top: every page has its own hour of the day that the landing page goes through, and in the dark all of them have the night. What a part of a page is about stands in the margin, as the groups do in the list on the landing page.

The build checks what a page claims about the repository, and stops when it is not so:

- `{{gh:spec/PROTOCOL.md#17-security-notes}}` becomes the address of that file on GitHub. The file has to be there, and a heading of that name has to be in it.
- `<pre data-lang="bash" data-from="relay/bun/README.md">` is a sample of code. Every line of it has to stand in that file, so that the site cannot give a command the folder itself does not give. `data-free="1"` lets the first line be our own. The same holds for `how.run` in `platforms.json`.
- The words "relay", "peer", "pairing" and "session" stop the build on a page that is not marked `technical` in `src/pages.ts`. `/self-host` and `/developers` explain "relay" before they use it.

Samples are coloured when the site is built (`src/highlight.ts`). The button that copies one is added by the script, so there is none without scripts. `/status` asks `/.well-known/contrail` of the service the page came from and says the answer in words (`src/status.ts`). It keeps no history, and without scripts it says how to ask by hand.

## Type

Code is set in Mona Sans Mono, which is GitHub's own file from `design/fonts`, unchanged, and so keeps its name.

`assets/contrail-sans.woff2` is a cut of Mona Sans (SIL Open Font License 1.1): basic Latin, weight 300 to 680, width 100 to 112, optical size 16 to 72. The licence reserves the name "Mona", so the cut has a name of its own. `design/fonts/LICENSE-Mona-Sans.txt` is its licence.
