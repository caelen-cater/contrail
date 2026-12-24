# Architecture

One protocol, one relay contract, one shared core, and a thin native app per platform. Every app is a sender, a receiver or both.

| Mode | What moves | Path |
| --- | --- | --- |
| URL cast | A media URL and its metadata | The receiver pulls straight from the source |
| Mirroring | Live screen, tab or camera | WebRTC: direct on the LAN, otherwise peer to peer, TURN as a last resort |
| File cast | A file on the sender | LAN: the sender serves it over HTTP with range requests. Remote: WebRTC data channel |

The relay carries encrypted control messages only, never video.

## Protocol

**Identity.** Each install makes an Ed25519 keypair on first launch. The device ID is a short base32 hash of the public key. Noise needs X25519 keys, so each install also has an X25519 static key signed by its identity key.

**Control messages.** CBOR envelopes (`v`, `from`, `to`, `type`, `seq`, `body`) over a WebSocket, either direct on the LAN or through the relay. Each sender and receiver pair runs a Noise handshake, so the relay sees only routing headers. Use `Noise_IK` for devices that are already paired and `Noise_XX` with a pre-shared key for first contact.

Message types:

- `hello`, `caps` (codecs, resolutions, supported modes)
- `session.open`, `session.close`
- `media.load` (url, title, poster, mime, startAt), `play`, `pause`, `seek`, `volume`, `stop`
- `rtc.offer`, `rtc.answer`, `rtc.ice`
- `status`, pushed by the receiver on every change so all senders stay in sync

Version the protocol from day one, and define how unknown message types and fields are handled, so older apps keep working with newer ones.

**Media.** H.264 is the baseline. Negotiate AV1, VP9 or HEVC when both ends support them. Opus for audio. Latency targets: under 100 ms on the LAN, under 250 ms through TURN.

## Discovery and pairing

**LAN.** Receivers advertise `_contrail._tcp` over mDNS. The TXT record holds device ID, display name, key fingerprint, capabilities, protocol version and home relay. Many guest and school networks block mDNS, which is why the QR code exists.

**QR code.** The receiver shows:

```
https://<relay>/c/<deviceId>?r=<relayHost>#k=<pairingSecret>
```

If the Contrail app is installed, it opens. If not, the page is the web sender. The sender connects to the relay named in `r` and uses `k` as the pre-shared key. `k` is in the URL fragment, so it never reaches a server. After pairing, both sides keep each other's public key and can reconnect without scanning.

**Typed code.** The relay must never see the whole code, or it could pose as the receiver. Split it the way Magic Wormhole does: the first part finds the receiver through the relay, and the second part stays on the two devices and goes into a PAKE (CPace or SPAKE2). Aim for 6 characters from an alphabet with no lookalikes, go longer if the math needs it, and rate limit guesses.

**Approval.** By default the receiver asks on screen before accepting a new sender. Guest mode, which accepts anyone with the current code, is opt-in. The code can rotate after every session so nobody can reuse it from home.

**Browser limit.** An HTTPS page can't open a plain WebSocket to a LAN device, so the web sender always signals through the relay. The video still goes direct when it can.

## Relay

Written once in TypeScript with Hono against a small storage and socket interface, with two adapters. Bun comes first. Cloudflare (Workers, one Durable Object per receiver with hibernating WebSockets, Realtime TURN) comes later and must pass the same conformance suite. If Cloudflare ever needs something Bun can't do, the protocol is wrong.

A relay does only this: authenticates devices with a signed challenge, tracks who is online, routes encrypted envelopes, resolves the public half of pairing codes, hands out short-lived TURN credentials, and serves the web sender.

```
GET  /v1/ws                     device socket
POST /v1/pair/code              receiver registers the public half of a code
GET  /v1/pair/code/:code        resolve it to a device ID
POST /v1/turn                   short-lived TURN credentials
GET  /c/:deviceId               web sender
GET  /.well-known/contrail      relay version and capabilities
```

Each receiver has one home relay, and senders connect to whichever relay the receiver uses. Relays don't talk to each other.

## Receiver

The home screen is what shows when nothing is casting. It defaults to Contrail's own screen with the pairing code, and can be set to any URL, such as a dashboard, calendar or sign. With a custom URL, a small QR code and typed code sit in a corner. A cast hides the home screen, and it comes back when the cast ends or times out.

Other software can control a receiver through a local HTTP API, protected by a token set at setup:

```
GET  /v1/status
PUT  /v1/home                   { url, refreshSec }
POST /v1/show                   { url, durationSec }   temporary takeover, then home
POST /v1/session/end
PUT  /v1/policy                 { approval: "open" | "onscreen" | "allowlist", rotateCode }
PUT  /v1/overlay                { qr, corner, size }
```

First real use: a TV by a door that shows a team dashboard all day. People cast slides over it with the code, and a task app pushes an announcement for five minutes with `/v1/show`.

**Raspberry Pi Zero 2 W.** It has 512 MB of RAM, hardware decode for H.264 only up to 1080p30, and 2.4 GHz Wi-Fi. Advertise only what it can decode. Use GStreamer for playback and WebRTC, and a light WebKit view (WPE, `cog`) for the home screen. Don't run full Chromium.

## Working with other casting systems

AirPlay, Google Cast and Miracast devices should appear in the same device list as Contrail ones. Don't build these now, but design the core so each one is a backend behind a single interface for discovery, capabilities and sessions. Adding one later must not change the protocol.

| System | Casting to a Contrail receiver | Casting from Contrail |
| --- | --- | --- |
| AirPlay | Yes, for mirroring and media without DRM | Apple apps use the system APIs. Elsewhere, URL casts first, then mirroring if possible |
| Google Cast | No. Google only lets certified devices show up as targets | Yes, URL casts and mirroring |
| Miracast | Where the Wi-Fi hardware and OS allow it | Later |

DRM video (Netflix, Disney+) can't be mirrored or cast by anyone outside those deals. Say so in the UI instead of showing a black screen.

## Platform apps, for later agents

| Platform | Role | Built with | Notes |
| --- | --- | --- | --- |
| iPhone, iPad, Mac | Both | SwiftUI | ReplayKit extension on iOS has about 50 MB of memory, so hardware H.264 only. ScreenCaptureKit on Mac |
| Apple TV | Receive | SwiftUI | |
| Android phone, tablet | Both | Kotlin, Compose | MediaProjection, Media3 |
| Google TV, Fire TV | Receive | Same Android project | The Fire TV build can't use Google Play Services |
| Windows, Linux desktop | Both | Tauri | |
| Chrome, Edge, Firefox | Send | TypeScript and WASM | Chrome needs an offscreen document for WebRTC |
| Web | Send | TypeScript and WASM | Phone browsers can't share a screen, so offer URL, file and camera there |
| Roku | Receive | BrightScript | No WebRTC, so URL casts only at first |

## SDK shape

The same API in JavaScript, Swift and Kotlin, all wrapping the core:

```ts
const c = new Contrail({ relay })
c.on('device', d => list.add(d))
await c.discover()

const device = await c.pair(qrUrl)        // or c.pairCode(code)
const session = await c.connect(device)
await session.cast({ url, title, poster, mime })
await session.mirror(stream)
session.on('status', s => ui.update(s))
```
