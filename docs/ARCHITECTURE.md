# Architecture

One protocol, one relay contract, one shared core, and a thin native app per platform. Every app is a sender, a receiver or both.

This is the overview. The wire protocol is in [`spec/PROTOCOL.md`](../spec/PROTOCOL.md), and wins where the two differ. The reasons behind changes are in [`DECISIONS.md`](DECISIONS.md).

| Folder | What is in it |
| --- | --- |
| `spec/` | The protocol, its schemas, test vectors and the conformance suite |
| `core/` | The protocol in Rust, with JavaScript, Swift and Kotlin bindings |
| `relay/core/` | The relay's rules, the same on every host |
| `relay/bun/`, `relay/cloudflare/` | Its two adapters: one's own machine, and the hosted relay at contrail.sh |
| `site/` | The pages at contrail.sh, served by the hosted relay |
| `apps/receiver-linux/` | The receiver for laptops, small computers and Raspberry Pi, and for Windows inside the desktop app |
| `sdk/js/` | The client for browsers. The web sender and the browser extension run on it |
| `apps/web/` | The web sender, served by the relay |
| `apps/extension/` | The extension for Chrome, Edge and Firefox |
| `apps/desktop/` | The app for Linux and Windows: sends, and starts a display |
| `apps/android/` | One project for Google TV, Fire TV, phones and tablets |
| `apps/apple/` | One project for Apple TV, Mac, iPhone and iPad |
| `apps/roku/` | The channel for Roku |
| `design/` | Colours, type, fonts and icons for all apps |
| `interop/` | Backends for other casting systems, and a command line sender for all of them |
| `e2e/` | A relay, a receiver and real browsers, tested together, and the conformance suite against both apps |

How far each app is stands in one place, `site/src/platforms.json`. The site and the tables in the [README](../README.md) say the same, and a test holds them to it.

| Mode | What moves | Path |
| --- | --- | --- |
| URL cast | A media URL and its metadata | The receiver pulls straight from the source |
| Mirroring | Live screen, tab or camera | WebRTC: direct on the LAN, otherwise peer to peer, TURN as a last resort |
| File cast | A file on the sender | LAN: the sender serves it over HTTP with range requests. Remote: WebRTC data channel |

The relay carries encrypted control messages only, never video.

## Protocol

**Identity.** Each install makes an Ed25519 keypair on first launch. The device ID is a short base32 hash of the public key. Noise needs X25519 keys, so each install also has an X25519 static key signed by its identity key.

**Control messages.** CBOR envelopes (`v`, `from`, `to`, `type`, `seq`, `ch`, `body`) over a WebSocket, either direct on the LAN or through the relay. Each sender and receiver pair runs a Noise handshake, so the relay sees only routing headers: the envelope's `type` says no more than "handshake" or "message", and the real message is sealed inside. `ch` names the channel, because one device can have several, such as two browser tabs. `Noise_IK` is for devices that are already paired and `Noise_XX` with a pre-shared key for first contact.

Message types, inside the encryption:

- `hello`, `caps` (codecs, resolutions, supported modes)
- `session.open`, `session.close`
- `media.load` (url, title, poster, mime, startAt), `play`, `pause`, `seek`, `volume`, `stop`
- `rtc.offer`, `rtc.answer`, `rtc.ice`
- `pair.state`, `pair.answer`, `pair.forget` for approval
- `status`, pushed by the receiver on every change so all senders stay in sync
- `ok`, `error`, `ping`, `status.get`, `bye`

Version the protocol from day one, and define how unknown message types and fields are handled, so older apps keep working with newer ones.

**Media.** H.264 is the baseline. Negotiate AV1, VP9 or HEVC when both ends support them. Opus for audio. Latency targets: under 100 ms on the LAN, under 250 ms through TURN.

## Discovery and pairing

**LAN.** Receivers advertise `_contrail._tcp` over mDNS. The TXT record holds device ID, display name, key fingerprint, capabilities, protocol version and home relay. Many guest and school networks block mDNS, which is why the QR code exists.

**QR code.** The receiver shows:

```
https://<relay>/c/<deviceId>?r=<relayHost>#k=<pairingSecret>
```

If the Contrail app is installed, it opens. If not, the page is the web sender. The sender connects to the relay named in `r` and uses `k` as the pre-shared key. `k` is in the URL fragment, so it never reaches a server. After pairing, both sides keep each other's public key and can reconnect without scanning.

**Typed code.** The relay must never see the whole code, or it could pose as the receiver. Split it the way Magic Wormhole does: the first part finds the receiver through the relay, and the second part stays on the two devices and goes into a PAKE (CPace or SPAKE2). Codes have 27 symbols and no lookalikes: 2 characters for the relay and 4 for the PAKE, which is CPace. A relay with more than 364 receivers hands out a third character. The receiver, not the relay, counts wrong guesses. The numbers are in section 8.3 of the protocol.

**Approval.** By default the receiver asks on screen before accepting a new sender, with buttons, or with a number to type on the sender when the display has nothing to press buttons with. Guest mode, which accepts anyone with the current code, is opt-in. The code changes after every session, every hour, and whenever someone is refused, so nobody can reuse it from home.

**Browser limit.** An HTTPS page can't open a plain WebSocket to a LAN device, so the web sender signals through the relay when it was loaded over https. The video still goes direct when it can. A page loaded over plain http on the same network, as during development, goes straight to the display.

## Relay

Written once in TypeScript with Hono against a small storage and socket interface, with two adapters that pass the same conformance suite. Bun is for a machine of one's own. Cloudflare (one Worker, with a Durable Object for each receiver and hibernating WebSockets) is the hosted relay at contrail.sh, and serves the site as well. If Cloudflare ever needs something Bun can't do, the protocol is wrong.

A relay does only this: authenticates devices with a signed challenge, tracks who is online, routes encrypted envelopes, resolves the public half of pairing codes, hands out short-lived TURN credentials, and serves the web sender.

```
GET  /v1/ws?room=<receiver>     device socket, one room per receiver
POST /v1/pair/code              receiver registers the public half of a code
GET  /v1/pair/code/:code        resolve it to a device ID
POST /v1/turn                   short-lived TURN credentials
GET  /c/:deviceId, GET /send    web sender
GET  /.well-known/contrail      relay version and capabilities
```

Two devices on different networks need the relay to name a STUN server, and sometimes a TURN server. The relay for Bun comes with coturn, which is both. The hosted one names Cloudflare's STUN server, and gives out credentials for Cloudflare's TURN once it has a key. It has none yet, and until then a screen or a file from another network does not reach a display on Ubuntu 24.04 or Debian 13, whose libnice gets no answer from that STUN server. [`relay/cloudflare/README.md`](../relay/cloudflare/README.md#turn) has the details.

Each receiver has one home relay, and senders connect to whichever relay the receiver uses. Relays don't talk to each other.

## Receiver

The home screen is what shows when nothing is casting. It defaults to Contrail's own screen with the pairing code, and can be set to any URL, such as a dashboard, calendar or sign. With a custom URL, a small QR code and typed code sit in a corner. A cast hides the home screen, and it comes back when the cast ends or times out.

Contrail's own screen also shows the time, and the weather once the owner has said where the display is. A display tells nobody where it is: until then there is no place and no weather, and nothing is asked of anyone. Nor is anything asked while the home screen shows no weather. The receiver, not the page, fetches the weather and hands it to the page with the rest of its state (`apps/receiver-linux/ui/README.md`), so the page never talks to the internet.

The default screen is a sky, drawn and not photographed, in three dimensions: from a hill over a bay, or from above the clouds. The sun, the moon and the stars stand as high as they really do for the place and the hour, the clouds are those of the weather there, and aircraft cross it and leave trails, which is where the name comes from. The display's name stands at the top left, the time and the temperature low on the left, and low on the right a small card with the QR code, the address and the code. What of this is shown, and how much of the weather, is the owner's choice. The sky itself is `sky/`, plain WebGL 2 without a library, and the landing page flies through the same one. A display with a graphics card draws it live, as finely as the card can. A Raspberry Pi, and any computer without a graphics card, has finished pictures of the same views instead, which came with the program: two of them laid over each other make the light of the hour, once a minute, and nothing runs in between. `apps/receiver-linux/ui/screens/sky/README.md` has the contract between the sky and what stands in front of it, and what was measured. Two more screens ship, a departure board and a chart, and computers with 512 MB of memory start with the board.

**What a receiver talks to.** Its relay and the TURN server that the relay names, the devices that cast to it, and the media and the pages it is told to show. It announces itself on its own network. It asks nobody else anything, with one exception that its owner has to switch on by naming a place. Then, while its home screen shows the weather, it asks [Open-Meteo](https://open-meteo.com/) for the weather there about every 15 minutes, and tells it the latitude and the longitude with two decimals (about a kilometre) and the unit: not its name and not its ID. Looking a town up for the settings sends the name that was typed to the same service. Both addresses are settings, for a copy of Open-Meteo of one's own. Weather data by Open-Meteo.com, under CC BY 4.0. Their free service is for non-commercial use.

Other software can control a receiver through a local HTTP API, protected by a token set at setup:

```
GET  /v1/status
PUT  /v1/display                { name, volume }
PUT  /v1/home                   { url, refreshSec, screen, clock: "auto" | "12" | "24",
                                  showName, showClock, showDate, weather: "off" | "simple" | "detailed", card: "tall" | "wide" }
POST /v1/show                   { url, durationSec }   temporary takeover, then home
POST /v1/session/end
PUT  /v1/policy                 { approval: "open" | "onscreen" | "allowlist", remember, rotateCode,
                                  approvalMethod: "auto" | "screen" | "number" }
PUT  /v1/overlay                { qr, corner, size, duringCast }
POST /v1/approval               { id, allow, remember }   answer the prompt on the display
POST /v1/code/rotate            a new code now
GET  /v1/devices                paired senders, and DELETE /v1/devices/:id to forget one
GET  /v1/places?q=Chicago       up to five towns of that name, to choose from
PUT  /v1/place                  { name, lat, lon, country }   where the display is, and DELETE /v1/place to forget it
PUT  /v1/weather                { unit: "auto" | "c" | "f", service, lookup }
PUT  /v1/airplay                { enabled, code }
```

It is on port 27272, together with the socket for apps on the same network and a settings page at `/`.

What it was made for first: a TV by a door that shows a team dashboard all day, while people cast slides over it with the code, and a task app pushes an announcement for five minutes with `/v1/show`.

The receiver is three parts: the core engine, a GStreamer player that knows nothing about the protocol, and a **stage** that puts pages, video and our own UI on the display. Our UI is a small web page (`apps/receiver-linux/ui`) in every stage. Going between home screen and cast always passes through black, and video is put in place or taken away only while the page says it is black.

- **Desktop**: one GTK 4 window. The owner's page, the video and our UI are layers of it, drawn together, so the UI can fade over live video.
- **Windows**: a window of its own, with the pages in WebView2 on a clear background and the video under them.
- **Kiosk**, for a Raspberry Pi and other small computers: the labwc compositor, `cog` for pages, the video in its own surface so that the hardware can show it directly, and a small overlay for the code and the approval prompt.
- **Headless**, for tests.

**Raspberry Pi Zero 2 W.** It has 512 MB of RAM, hardware decode for H.264 only up to 1080p30, and 2.4 GHz Wi-Fi. It advertises only what it can decode. It uses GStreamer for playback and WebRTC, and a light WebKit view (WPE, `cog`) for the home screen. It does not run full Chromium. Its H.264 decoder needs the Raspberry Pi kernel: Debian's own does not have the driver.

## Working with other casting systems

AirPlay, Google Cast and Miracast devices should appear in the same device list as Contrail ones. In the core each one is a backend behind a single interface for discovery, capabilities and sessions (`contrail_core::backend`), so adding one does not change the protocol. Sending to Google Cast and AirPlay devices is built, in [`interop/`](../interop). Miracast is not. A cast that comes in from another system, as AirPlay does on Linux, is a session like any other (`Receiver::other_cast`), so apps can see it, end it and ask before they replace it.

| System | Casting to a Contrail receiver | Casting from Contrail |
| --- | --- | --- |
| AirPlay | Mirroring without DRM, on Linux, through the owner's own UxPlay as a separate program. Off until switched on | Apple apps use the system APIs. Elsewhere, links, files and mirroring in `interop/airplay`, without FairPlay |
| Google Cast | No. Google only lets certified devices show up as targets | Yes, URL casts and mirroring |
| Miracast | Where the Wi-Fi hardware and OS allow it | Later |

DRM video (Netflix, Disney+) can't be mirrored or cast by anyone outside those deals. Say so in the UI instead of showing a black screen.

## Platform apps

What each one is built with. How far it is stands in the [README](../README.md).

| Platform | Role | Built with | Notes |
| --- | --- | --- | --- |
| iPhone, iPad, Mac | Both | SwiftUI | ScreenCaptureKit, on iOS from version 27. Older iOS needs a ReplayKit extension with about 50 MB of memory, so hardware H.264 only |
| Apple TV | Receive | SwiftUI | |
| Android phone, tablet | Both | Kotlin, Compose | MediaProjection, Media3. Apps that target API 37 need a permission for anything on the LAN |
| Google TV, Fire TV | Receive | Same Android project | Nothing in it needs Google Play services, so one app serves both. New Fire TV Sticks run Vega OS, which can't run Android apps |
| Windows, Linux desktop | Both | Tauri, GStreamer | The web view has no WebRTC on Linux, so capture, sending and playing are native on both. The display is the receiver for Linux with a window for Windows |
| Chrome, Edge, Firefox | Send | An extension on `sdk/js` | Chrome and Edge hand over a tab with its sound. Firefox has no interface for that, so it sends windows, screens and videos |
| Web | Send | TypeScript and WASM | Most phone browsers can't share a screen, so it offers URL, file and camera there |
| Roku | Receive | BrightScript | No WebRTC, so URL casts only. No X25519 or ChaCha20 built in, so the channel has its own |

## SDK shape

Every library wraps the core. The one for JavaScript is [`sdk/js`](../sdk/js):

```ts
const contrail = new Contrail({ relay })
contrail.on('device', device => list.add(device))
await contrail.discover()

const device = await contrail.pair(qrUrl)        // or contrail.pairCode(code)
const session = await contrail.connect(device)
await session.cast({ url, title, poster, mime })
await session.mirror(stream)
session.on('status', status => ui.update(status))
```

Swift and Kotlin have the core itself, in [`core/contrail-ffi`](../core/contrail-ffi): a `SenderLink` or a `Receiver`, which opens no sockets and which the app drives in a loop.
