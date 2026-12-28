# The site

The page at the root of contrail.sh: the box for the code a display shows, and under it what Contrail is. Plain HTML, CSS and TypeScript, built by Bun with no dependencies at run time.

```bash
bun run build          # dist/, with hashed names under /assets/, and what a first visit weighs
bun run dev            # builds, then serves dist/ at http://127.0.0.1:4400 as the hosted service would
bun run check          # types
bun run test           # the logic: the code box, the hours, the list of what exists, the display's story
bun run test:browser   # the built page in a real browser, under the service's own policy
```

The hosted service serves this folder's `dist/` at `/` and the web sender at `/send`: `relay/cloudflare/tools/build.ts` puts the two together and stops if both have a file of the same name that is not the same file. So the icons are copied from `apps/web/public` when the site is built, and everything else here has a name of its own.

## The idea

The sky is the page. The first screen is the live sky of the display's home screen, at the visitor's own hour, with the code box standing in it. Moving down the page goes through one day: fog at 07:18, noon, the evening, dusk and the night, each with one thing to say. A finished code leaves as a trail across the sky, to `/send#code=<CODE>`, and the sky gives way to the ground colour of the page that sends.

On the second plate stands a display, in the same morning its own home screen shows. As the page is moved it goes through a cast in four moments: the home screen with its card, the typed code arriving as a trail, the question with Allow, and through black to what plays. Its face is set in hundredths of the screen's height, with the numbers of `apps/receiver-linux/ui/screens/sky/face/face.css`, so it is the real home screen at any size and not a picture of it.

There is no light or dark theme: the light is the hour.

## What works where: one file

`src/platforms.json` says what exists, whether it sends or is a display, how far it is (`today`, `testing` or `building`), one honest sentence, its folder in the repository, and under `get` a download or store address once there is one. Every list on the site is made from it.

**To change a state, change that one word and build.** `today` is for what has been run for real on that system. What ran only in an emulator, a simulator, a container or CI is `testing`. The build stops if an entry names a folder that is not there, has no sentence, or uses a word the site does not use (`src/platforms.ts`, `problems`).

## Files

| File | What it is |
| --- | --- |
| `src/index.html`, `src/404.html` | The pages. `{{...}}` is filled in by `build.ts`, which also holds where each link leads |
| `src/platforms.json`, `src/platforms.ts` | What exists and how far it is, and the lists made from it |
| `src/site.css` | The whole look, on `design/tokens.css` |
| `src/hours.ts`, `src/first.ts` | Which still sky stands in for the live one at this hour, and which ink stands on it. `first.ts` runs before the first picture |
| `src/code-field.ts`, `src/code-logic.ts` | The code box, on `apps/web/src/code.ts`, so that both pages read a code the same way |
| `src/day.ts`, `src/story.ts` | The skies that follow one another as the page is moved, and the moments of the display |
| `src/sky.ts` | Fetches the scene from `apps/receiver-linux/ui/screens/sky/scene` and runs it while it can be seen |
| `assets/` | The still skies and the type, kept in the repository so that a build needs neither a browser nor Python |
| `public/contrail-sky.jpg` | The picture other sites show beside a link, made by `tools/og.mjs` |
| `tools/serve.ts` | Serves `dist/` with the headers of `relay/core`, for looking and for the browser test |
| `tools/skies.mjs`, `tools/skies.py`, `tools/font.py`, `tools/og.mjs` | Make the skies, the type and the link picture. Run by hand when the scene, the font or the logo changes |
| `tools/shots.mjs`, `tools/contrast.mjs` | Pictures of every plate and moment, and the contrast of every piece of text against the sky behind it |

## What it holds to

- The code box is plain HTML and can be typed in before the page's script has loaded. An empty box holds nothing but a stroke that waits, so that no example can be taken for a code. The scene is fetched after the page has loaded.
- A code goes by itself when it is complete. The service says how long its codes are (`codeLength` in `/.well-known/contrail`). Without that answer the arrow stays, because six characters may be the start of a longer code.
- Contrast comes from the sky and not from shadows: each still was chosen, and some were turned left to right, so that words stand on calm sky and no trail crosses them. Over each sky lies a little more of what a sky has anyway, deeper overhead for light ink and pale haze near the ground for dark ink. `tools/contrast.mjs` measures the result against the still skies. It cannot measure the live sky, whose clouds are different every day.
- Without scripts the page is the same plates one under the other, with their pictures, and the display shows its home screen. Sending itself needs scripts, and the page says so, with a plain link to `/send`.
- Where a plate's words do not fit the window (a phone on its side, a page made twice as large), nothing is held still and the plates follow one another as a page does.
- Without WebGL, with `Save-Data`, or on a computer with 1 GB of memory, the picture for the hour stays. With `prefers-reduced-motion` the scene keeps still, the trail is left out, and the display is one still picture.
- The scene draws only while the first screen is in view and the tab is showing.
- Nothing is asked of another host, there are no cookies, and nothing is inline: the page lives under the policy in `relay/core/src/web.ts`. The form is handled by the script, because that policy has `form-action 'none'`.
- Before the scene, a first visit weighs under 150 KB compressed, and the build stops if it does not.

## Pages that are not written yet

`/apps`, `/self-host`, `/developers`, `/privacy` and `/status` do not exist yet. Until they do, the links that will lead to them lead to places on this page or in the repository: `LINKS` in `build.ts`.

## Type

`assets/contrail-sans.woff2` is a cut of Mona Sans (SIL Open Font License 1.1): basic Latin, weight 300 to 680, width 100 to 112, optical size 16 to 72. The licence reserves the name "Mona", so the cut has a name of its own. `design/fonts/LICENSE-Mona-Sans.txt` is its licence.
