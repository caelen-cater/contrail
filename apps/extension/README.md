# Browser extension

Sends a tab with its sound, a window, a whole screen, a link or the video on a page to a Contrail display. One code base for Chrome, Edge and every other Chromium (from version 127) and for Firefox (from 142), on top of [`@contrail/sdk`](../../sdk/js).

| | Chrome, Edge | Firefox |
| --- | --- | --- |
| This tab, with its sound | Yes, without a picker | No. Firefox gives extensions no way to do it |
| A window or a screen | Yes, through the browser's picker | Yes, from a small window that has to stay open. Without sound |
| The video on a page | Yes, when it has an address of its own | Yes, the same |
| A link, a video or a picture, with the right mouse button | Yes | Yes |

A video on a page goes to the display as an address, and the display fetches it by itself. It starts where the page was, the page's player stops, and it gets the position back at the end. Videos that a page puts together piece by piece have no such address: the popup says so and offers the tab. Protected video (Netflix, Disney+) stays black on any display, and the popup says that too.

## Try it

```bash
bun install && core/build-wasm.sh
node apps/extension/scripts/build.mjs
```

- **Chrome or Edge:** open `chrome://extensions`, switch on **Developer mode**, press **Load unpacked** and choose `apps/extension/dist/chrome`.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, press **Load Temporary Add-on** and choose `apps/extension/dist/firefox/manifest.json`. It is gone when Firefox closes.

Codes are looked up on `contrail.sh`. For another relay, open the popup, press the button on the upper right, and write its host under **Site next to the code**, such as `localhost:8080`. Plain http on any other host needs `http://` in front.

## What it asks for

Installing it shows no warning. It reads a page only after somebody has clicked the icon or its line in the menu there (`activeTab`, `scripting`), to find the video on it. `contextMenus`, `storage` and, in Chrome, `offscreen` are the rest. It asks for no hosts.

Chrome's permission for sending a tab is called `tabCapture`, and its warning reads "Read and change all your data on all websites". It is asked for the first time that somebody wants to send a tab, after the popup has said what it is for. Everything else works without it.

## How it is made

| File | What it is |
| --- | --- |
| `src/stage.ts` | Holds the cast: the connection, what is captured, and where things stand. The steps from a code to a cast are the `Caster` of the SDK's button |
| `src/offscreen.ts` | Where the stage is in Chrome: a document that nobody sees. It closes itself 20 seconds after the last use |
| `src/share.ts` | Where the stage is in Firefox while a window or a screen is sent. For everything else it is in the popup, and a film goes on without it |
| `src/popup.ts` | The popup. It looks at the page, asks for the stage, and draws |
| `src/line.ts` | The line between the two: plain data over a port. `src/shown.ts` says what goes over it |
| `src/background.ts` | The menu, the icon, and what an offscreen document cannot do itself |
| `src/page.ts` | What runs in the page: finding its video, stopping it, moving it |
| `src/ui/` | The view, the same for the popup and for Firefox's window |
| `src/words.ts` | Every sentence |
| `src/manifest.mjs` | Both manifests |
| `icons/` | Drawn from `design/icons` by `scripts/icons.mjs`. The second set is for while something is on a display |

Three things about Chrome that cost time to find out:

- It closes the popup when it starts to capture the picture of the tab. So that comes last, after the display has said yes and any number has been typed.
- It hands over a tab only when the extension had `tabCapture` before its icon was clicked there. A click from before the permission stays without effect until the tab goes to another site, so the extension starts itself again once it has been allowed.
- `getDisplayMedia` works in an offscreen document, and without a click.

## Tests

```bash
cd apps/extension
bun run test                                  # the stage, the words, the manifests
node test/looks.mjs --pictures pictures       # every scene in a page, light and dark, against a make-believe display

cd ../../e2e                                  # with a relay and a receiver, on a desktop that nobody sees (Xvfb)
bun src/extension.ts                          # Chromium. BROWSER_CHANNEL=chrome or msedge takes another one
FIREFOX=/path/to/firefox bun src/extension-firefox.ts
bun src/extension-conformance.ts
```

The tests press the real button in the toolbar, answer the browser's own questions with the mouse and the keyboard, and read what the display decodes. `.github/workflows/browser.yml` runs all of them.

## Publishing

[`store/`](store) has the texts, the pictures and the steps for each shop.
