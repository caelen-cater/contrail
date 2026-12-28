# Putting it into the shops

The two files come out of every green run of the workflow [Browser](https://github.com/caelen-cater/contrail/actions/workflows/browser.yml): open the last one and download the artifact `extension`. It has `contrail-chrome-<version>.zip`, for Chrome and for Edge, and `contrail-firefox-<version>.zip`, just as they were tested there in Google Chrome, Microsoft Edge and Firefox.

To make them yourself:

```bash
bun install && core/build-wasm.sh
cd apps/extension && bun run zip
```

They are then in `dist/`. Two builds of the same source give the same files, byte for byte. The version is the one in `apps/extension/package.json`, and each upload needs a higher one.

Before the first time, `https://contrail.sh` has to answer, because it is where codes are looked up, and the privacy text below has to be on a page of its own, such as `https://contrail.sh/privacy`.

## Chrome Web Store

1. Sign in at <https://chrome.google.com/webstore/devconsole> with the Google account that is to own it, and pay the one-time fee of 5 US dollars. Turn on two-step verification, or nothing can be published.
2. **Add new item**, and upload `contrail-chrome-<version>.zip`.
3. **Store listing:** the description below, category **Tools**, language English (UK). The icon is in the zip already. Upload `1-displays.png` to `5-settings.png` as screenshots and `tile.png` as the small promo tile.
4. **Privacy:** copy the single purpose and the reasons from below. **Are you using remote code?** No. Tick nothing under data usage, tick the three statements under it, and give the address of the privacy text.
5. **Distribution:** public, all regions. Then **Submit for review**. It usually takes a few days.

## Microsoft Edge Add-ons

1. Register at <https://partner.microsoft.com/dashboard/microsoftedge>. It is free and needs a Microsoft account.
2. **Create new extension**, and upload the same `contrail-chrome-<version>.zip`.
3. Availability: public. Properties: category **Productivity**, "accesses personal information": no, and the address of the privacy text.
4. Store listing, English: the description below, `icons/icon-128.png` as the logo, the same screenshots, `tile.png` as the small promotional tile.
5. In the notes for certification, paste "How to test it" from below, then **Publish**.

## Firefox Add-ons

1. Sign in at <https://addons.mozilla.org/developers/> with a Mozilla account. It is free.
2. **Submit a New Add-on**, **On this site**, and upload `contrail-firefox-<version>.zip`. The checks should show no errors and no warnings.
3. **Do you use code generators, minifiers or bundlers?** Yes. Upload the source, made with `git archive --format=zip -o contrail-source.zip HEAD`, and paste "How to build it" from below.
4. Summary and description from below, category **Photos, Music & Videos**, licence **Apache License 2.0**, the same screenshots, "This add-on has a privacy policy" with the text below.
5. The ID is `extension@contrail.sh` and is in the manifest. It can never be changed after the first upload.

## Texts

**Name:** Contrail

**Summary:** Send a tab, a window, your screen or a video to a Contrail display.

**Description:**

> Put what is in your browser on a display: a TV, a projector, a screen in a meeting room.
>
> Click the icon, pick the display, and it is there. Send the tab you are on with its sound, a window, or your whole screen. If the page has a video, send the video itself: the display plays it in full quality, and it goes on when you close the browser. Right-click a link, a video or a picture to send only that.
>
> The first time, type the code that the display shows. After that it knows your browser.
>
> While something is on, the same icon is the remote control: pause, jump, volume, stop.
>
> There is no account. The picture goes straight to the display where the network lets it, and it is encrypted in any case. Contrail is open source, for the display as well: turn a laptop or a small computer into one, and run your own server if you like.
>
> You need a display that runs Contrail. Netflix, Disney+ and other protected video cannot be sent by anybody but their own apps. In Firefox a single tab cannot be sent, because Firefox does not let extensions do that. Send its window instead.

**Single purpose:** Sends what the person chooses (a tab, a window, a screen, a link or a video on a page) to a display that runs Contrail, and controls it there.

**Reasons for each permission:**

| Permission | Reason |
| --- | --- |
| `activeTab` | When the person clicks the icon, the popup shows a small picture of the tab that would be sent, and Chrome lets it be captured. No other tab can be seen |
| `scripting` | After that click, a function looks for a video on the page, so that it can be sent instead of the tab. While it plays on the display, the page's player is stopped, and moved to the right place at the end |
| `contextMenus` | "Send link to Contrail" on links, videos, sound and pictures |
| `storage` | The displays that know this browser, its keys, its name and the site for codes. Only on this computer |
| `offscreen` | Holds the WebRTC connection and the captured picture and sound while the popup is closed |
| `tabCapture` (optional) | Captures the picture and the sound of the tab that the person sends. Asked for when somebody does that for the first time |

**Privacy text:**

> Contrail collects nothing. There is no account, no tracker and no statistics.
>
> What you send goes to the display that you picked. The connection is encrypted between the two. To find the display, the extension asks the site that stands next to its code, contrail.sh unless you have set another one. That site sees your address on the internet, which display you are looking for and when, as every website does. It cannot see what you send, not even when the picture has to pass through a server.
>
> When you send the video on a page or a link, the display opens that address itself.
>
> On your computer the extension keeps the names of your displays, the keys for them, and your settings. "Forget" in its settings removes a display, and uninstalling the extension removes everything.

**How to test it, for reviewers:**

> A display is needed. On any Linux computer with Docker and Rust: `git clone https://github.com/caelen-cater/contrail && cd contrail`, then follow "Try it" in README.md to start a relay and a receiver. In the settings of the extension, write the address of the relay under "Site next to the code". Open any page, click the icon, type the code that the display shows, and say yes on the display.

**How to build it, for Mozilla:**

> Ubuntu 24.04, Rust 1.97 or later with the target `wasm32-unknown-unknown` (`rustup target add wasm32-unknown-unknown`), Bun 1.4 and Node 22. In the root of the source: `core/build-wasm.sh && bun install --frozen-lockfile && node apps/extension/scripts/build.mjs --zip`. The result is `apps/extension/dist/contrail-firefox-<version>.zip`. The JavaScript is bundled and not minified. The WebAssembly file is made from `core/`, which is Rust.
