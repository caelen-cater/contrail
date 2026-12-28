# The site

The pages of contrail.sh: at the root the box for the code a display shows, and under it what Contrail is, and behind it five pages for reading. Plain HTML, CSS and TypeScript, built by Bun with no dependencies at run time.

```bash
bun run build          # dist/, with hashed names under /assets/, and what a first visit weighs
bun run dev            # builds, then serves dist/ at http://127.0.0.1:4400 as the hosted service would
bun run check          # types
bun run test           # the logic: the code box, the hours, what exists, the display's story, samples, the status
bun run test:browser   # the built pages in a real browser, under the service's own policy
BROWSER=firefox bun run test:browser   # or webkit, after `npx playwright install --with-deps firefox`
```

`.github/workflows/site.yml` runs the last one in Chromium, Firefox and WebKit. None of them is Safari on a phone, which nobody has tried.

The hosted service serves this folder's `dist/` at `/` and the web sender at `/send`: `relay/cloudflare/tools/build.ts` puts the two together and stops if both have a file of the same name that is not the same file. So the icons are copied from `apps/web/public` when the site is built, and everything else here has a name of its own.

The landing page and the web sender are meant to be one thing, so they share what both show: the still skies, the live scene, the type and `first.ts`. `shared.ts` makes these for both builds under the same hashed names (`apps/web/vite.config.ts` runs it), so the step from one page to the other fetches nothing twice. A finished code stays where it was typed, its line becomes the trail of the way to the display, and the web sender begins with exactly that picture. `src/known.ts` lists the displays this browser knows under the code, from the storage that the web sender keeps on the same site.

## The idea

The sky is the page. The first screen is the live sky of the display's home screen, at the visitor's own hour, with the code box standing in it. Moving down the page goes through one day: fog at 07:18, noon, the evening, dusk and the night, each with one thing to say. A finished code leaves as a trail across the sky, to `/send#code=<CODE>`, and the sky gives way to the ground colour of the page that sends.

On the second plate stands a display, in the same morning its own home screen shows. As the page is moved it goes through a cast in four moments: the home screen with its card, the typed code arriving as a trail, the question with Allow, and through black, where the display names who is about to share, to what plays: the screen of a laptop, with a recipe open on it. Under the display stands what the page that sends says then. Its face is set in hundredths of the screen's height, with the numbers of `apps/receiver-linux/ui/screens/sky/face/face.css`, so it is the real home screen at any size and not a picture of it.

There is no light or dark theme: the light is the hour.

## What works where: one file

`src/platforms.json` says what exists, whether it sends or is a display, how far it is (`today`, `testing` or `building`), one honest sentence about that (`note`), what it can do (`does`), its folder in the repository, how to build it today (`how`), and under `get` a download or store address once there is one. The list on the landing page, which is a name and a state on one line, and both lists on `/apps`, which say the rest, are made from it. An entry with a `get` shows that link, named by `getName`, and nothing else on the site has to change.

**To change a state, change that one word and build.** `today` is for what has been run for real on that system. What ran only in an emulator, a simulator, a container or CI is `testing`. The build stops if an entry names a folder that is not there, has no sentence, or uses a word the site does not use (`src/platforms.ts`, `problems`).

## Files

| File | What it is |
| --- | --- |
| `src/index.html`, `src/404.html` | The landing page, and the page for an address with nothing at it. `{{...}}` is filled in by `build.ts`, which also holds where each link leads |
| `src/pages/`, `src/pages.ts`, `src/paper.css` | The pages for reading, their titles, and their look |
| `src/reading.ts`, `src/status.ts`, `src/highlight.ts`, `src/lost.ts` | The copy button and the question to the service, the colours of samples, and the code box of the 404 page |
| `src/platforms.json`, `src/platforms.ts` | What exists, how far it is and how to build it, and the lists made from it |
| `src/site.css` | The whole look, on `design/tokens.css` |
| `shared.ts` | The files that the web sender has too, under the names both builds give them |
| `src/hours.ts`, `src/wear.ts`, `src/first.ts` | Which still sky stands in for the live one at this hour, and which ink stands on it. `first.ts` runs before the first picture, and `wear.ts` looks at the clock again every minute, here and on the page that sends, and says whether this computer can paint the live sky |
| `src/veil.css` | The air between the first sky and the words on it, for both pages |
| `src/code-field.ts`, `src/code-logic.ts` | The code box, on `apps/web/src/code.ts`, so that both pages read a code the same way |
| `src/day.ts`, `src/story.ts` | The skies that follow one another as the page is moved, and the moments of the display |
| `src/sky.ts` | Fetches the scene from `apps/receiver-linux/ui/screens/sky/scene` and runs it while it can be seen |
| `assets/` | The still skies and the type, kept in the repository so that a build needs neither a browser nor Python |
| `public/contrail-sky.jpg` | The picture other sites show beside a link, made by `tools/og.mjs` |
| `tools/serve.ts` | Serves `dist/` with the headers of `relay/core`, for looking and for the browser test |
| `tools/skies.mjs`, `tools/skies.py`, `tools/font.py`, `tools/og.mjs` | Make the skies, the type and the link picture. Run by hand when the scene, the font or the logo changes |
| `tools/shots.mjs`, `tools/contrast.mjs` | Pictures of every plate and moment, and the contrast of every piece of text against the sky behind it |
| `tools/pages.mjs`, `tools/strip-contrast.mjs` | Pictures of the pages for reading, and the contrast of what stands in their strip of sky |

## What it holds to

- Every plate says its one thing at one size (`--head` in `src/site.css`), and the skies begin to change with the first turn of the wheel.
- The code box is plain HTML and can be typed in before the page's script has loaded. An empty box holds nothing but a stroke that waits, so that no example can be taken for a code. The scene is fetched after the page has loaded.
- A whole link in the box is no code. The link from a display's QR code opens that display, and a link to the page that sends gives up its code (`linkIn` in `src/code-logic.ts`). While something in the box was refused, the arrow is off.
- A code goes by itself when it is complete. The service says how long its codes are (`codeLength` in `/.well-known/contrail`). Without that answer the arrow stays, because six characters may be the start of a longer code.
- Contrast comes from the sky and not from a tint: each still was chosen, and some were turned left to right, so that words stand on calm sky and no trail crosses them. The first sky, still or live, has layers over it (`src/veil.css`, which the page that sends takes too). The depth is laid on as soft light over the whole width, so that it has no shape: it deepens the blue for light ink, or lifts it for dark ink, and leaves the sun, the clouds and the trails as bright as they are. By day it goes on up to twice, more under a low sun, whose sky is pale (`wearSky` in `src/wear.ts`). The last layer keeps the sky quiet behind the lines of words and the top of the page: a cloud or a trail that is brighter there than the blue of that height gives way to that blue, and the rest of the sky is free. The skies further down the page have a little more of what a sky has anyway, deeper overhead for light ink and pale haze near the ground for dark ink. `tools/contrast.mjs` measures the result against the still skies, and the browser test of `apps/web` measures the live one at fifteen hours of a day.
- Without scripts the page is the same plates one under the other, with their pictures, and the display shows its home screen. Sending itself needs scripts, and the page says so, with a plain link to `/send`.
- Where a plate's words do not fit the window (a phone on its side, a page made twice as large), nothing is held still and the plates follow one another as a page does.
- Without a graphics card that can draw it (one that draws in software is none: `canPaint` in `src/wear.ts` reads its name, for both pages), with `Save-Data`, or on a computer with 1 GB of memory, the picture for the hour stays. The scene does not start while somebody types. `?live=1` starts it on a computer that draws in software, for tests and pictures. With `prefers-reduced-motion` the scene keeps still, the trail is left out, and the display is one still picture.
- The scene draws only while the first screen is in view and the tab is showing.
- Nothing is asked of another host, there are no cookies, and nothing is inline: the page lives under the policy in `relay/core/src/web.ts`. The form is handled by the script, because that policy has `form-action 'none'`.
- Before the scene, a first visit weighs under 150 KB compressed, and the build stops if it does not.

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
