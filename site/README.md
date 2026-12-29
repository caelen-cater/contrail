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

The landing page is one flight through one day. The first screen is the edge of the world from very high before sunrise, almost black, with the box for the code in it. Moving down the page is flying down: sunrise over red cloud tops, white towers of cloud in the morning, through them, the sunlit coast, a golden evening over the harbour town, a rose sky over the fields, one house at nightfall with a lit window, in through that window, and the display on the wall of its room, which shows its code, with the box for the code beside it once more. On the way the page says what Contrail is: what the name means, how it works (four lines, one lit at a time, beside a display and the page that sends), what can be sent, how it gets there, and the sky a display shows while it waits. Where it works and that it is open stand on solid ground, with the board of everything that exists and both samples of code, and the world comes back after them.

The sky is the living one of `sky/`. `src/flight.json` is the score: for every station how far along the sky's own journey it lies (`u`, see `sky/src/journey.js`), how the camera is turned there so that the words stand on calm ground, how wide it looks, and the small line of hour, height and place beside the kicker. `src/flight.ts` turns a place of the scroll into two stations and their share, `src/way.js` turns that into the moment the sky draws (camera, sun, weather, the aircraft that cross), and `src/stage.ts` is the seam behind which it is painted:

- `src/engine.ts` is the living sky on a canvas behind the page. It is fetched when the page is idle or at the first scroll, only where a graphics card is found, and never while a code is typed or the page is moved. Nothing of it is shown until everything is made (`sky.whole`) and every station has been drawn once unseen, so that the card stalls where nobody sees it. Then it takes over while the page rests, softly, over the still of the same place. While nobody scrolls it draws 24 pictures a second, so that wind, water and aircraft go on. It stops while the page is hidden or the window is on solid ground. Where the plainest step of the sky is still too dear, it gives up and the stills come back. When the browser takes the graphics card away, the stills are the page at once, and the sky comes in again when the engine has made everything anew, or stays away after fifteen seconds.
- `src/stills.ts` is the same flight in stills: one picture of every station, wide and tall (`stills/`), drawn by the sky itself at exactly the station's camera. They are the first thing seen at every station, and the whole page where there is no WebGL 2 or no graphics card, for whoever asked for less motion or to save data, and with `?sky=off`. A still grows a little while it is in the window. Between two stations the camera pushes on into the still that is left, which thins out into the haze of the air there (`haze` in the score), and the next comes out of that haze: the window is never empty and never dark between them.

`?sky=best`, `good`, `low` or `least` asks for the living sky at that step whatever the computer, for looking and for tests.

From the house the camera flies in one straight line through the window to its place in the room, which `roomCamera` in `way.js` works out for the shape of the window: square before the wall, so that the display is a true rectangle, to the right in a wide window with the wall beside it free for the box, in the middle of a narrow one with the box under it. The page lays the display's real face exactly over the display in the picture (`display` of the stage says where it is).

The stills are drawn on a hosted machine: `e2e/graphics/landing/` is a small page that takes `way.js` and `flight.json` from here, `make.mjs` there writes its list of shots, and the film workflow draws them (`gh workflow run film.yml -f folder=e2e/graphics/landing -f build=e2e/graphics/landing/build.sh -f machine=macos-15`). Each PNG becomes a WebP in `stills/`. The same folder films the flight (`fly-*`).

A display's face is set in hundredths of the screen's height, with the numbers of `apps/receiver-linux/ui/screens/sky/face/face.css`, so it is the real home screen at any size and not a picture of it. The skies on those displays (`assets/home-*.webp`) are the home screen's own, drawn without its face by `apps/receiver-linux/stills/shoot.mjs`.

## What works where: one file

`src/platforms.json` says what exists, whether it sends or is a display, how far it is (`today`, `testing` or `building`), one honest sentence about that (`note`), what it can do (`does`), its folder in the repository, how to build it today (`how`), and under `get` a download or store address once there is one. The board on the landing page, with the state of every entry, and both lists on `/apps`, which say the rest, are made from it. An entry with a `get` shows that link, named by `getName`, and nothing else on the site has to change.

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
| `src/flight.json`, `src/flight.ts`, `src/way.js`, `src/stage.ts`, `src/engine.ts`, `src/stills.ts`, `stills/` | The flight: its score, the place of the scroll as two stations and their share, the moment the sky draws there, the seam, the living sky behind it, and the stills |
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
- Words stand where the picture is calm: deep sky, sea, shaded land. That is done by aiming the cameras (`turn` in `flight.json`), and by a shade that lies under the column of words only, comes and goes with them and has no edge. A station can also be a little darker as a whole (`dim`). The words of a part come when its picture is nearly there and go before the next one comes, quickly, so that nobody stops at a paragraph that is half there.
- Scrolling is the visitor's: nothing snaps and nothing is taken over. While the page moves only transforms and opacities change. A part whose content fits the window is held still for a while (`position: sticky`), and where it does not fit, as on a phone, it is read as a page is.
- Stills of the lower parts are fetched when the flight is two stations away, and the pictures on the displays when they come near the window. A tall window gets the tall stills.
- Without scripts the page is the same parts one under the other, each on the colour of its hour, with the first screen drawn by the stylesheet. Sending itself needs scripts, and the page says so, with a plain link to `/send`.
- With `prefers-reduced-motion` there is no living sky, the stills stand still and one is exchanged for the next, nothing is held, and the story is told whole.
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
