# Android: phone, tablet, Google TV and Fire TV

## Before you start

Contrail is an open source casting system. Anyone can put a screen, a video or a file on any display, on the same network or over the internet. The protocol, a shared Rust core, a self-hosted relay, a Linux receiver and a web sender exist and are tested. You add to that.

Read these first, in this order:

1. `README.md`: how to run what exists. Run it, so that you have seen a cast.
2. `docs/ARCHITECTURE.md`: the overview.
3. `spec/PROTOCOL.md`: the contract.
4. `docs/DECISIONS.md`: why things are the way they are.
5. `core/README.md`: the engine and its bindings.

6. `apps/receiver-linux/crates/display/src/app.rs`: a complete receiver around the core. Yours has the same shape: the engine decides, a player plays, a small state machine says what is on the display.

## What to build

You own `apps/android/`: one Gradle project, Kotlin and Compose, with a shared module and these apps.

**Phone and tablet, both roles.** Send the screen, a link, a photo, a video or the camera. Appear in the share sheet as "Send to Contrail". Receive on a tablet that stands somewhere as a display. Open `https://<relay>/c/...` and `contrail://c/...` links, scan QR codes inside the app, and type codes.

**Google TV and Android TV, receiver.** Home screen, approval with the remote, mirrors, URL and file casts. Compose for TV.

**Fire TV, the same receiver without Google Play services.** Fire OS 7, 8, 14 and 16 are API 28, 30, 34 and 36. No Cast SDK, no FCM, no ML Kit that needs them. New Fire TV Sticks run Vega OS, which cannot run Android apps at all: note it in the README and do not try.

How to build it:

- The core comes through UniFFI, as the package `sh.contrail.core`. `core/build-bindings.sh android` writes the Kotlin sources and builds the libraries with `cargo ndk`. That part of the script has never been run, because there was no NDK: you are the first. Check that the libraries have 16 KB pages, and that TV builds have arm64. `core/contrail-ffi/README.md` has a complete example with OkHttp, and the ProGuard rules for JNA.
- UniFFI is under MPL-2.0 and JNA can be used under Apache-2.0. Both belong in the app's list of licences.
- WebRTC: a current prebuilt `libwebrtc` such as `io.github.webrtc-sdk:android` (check its licence and version). Playback: Media3.
- Port at least one of the receiver's home screens (`apps/receiver-linux/ui/screens`) to Compose, with the start and end of a cast animated the way that is described in `apps/receiver-linux/ui/README.md`. Going between home and cast passes through black, and the video is swapped in only while it is black.

What an implementing engineer usually gets wrong here:

- **MediaProjection.** Order: `createScreenCaptureIntent()`, then `startForeground` with type `mediaProjection`, then `getMediaProjection()`, then `registerCallback`, then one `createVirtualDisplay()`. On Android 14 and later the consent and the virtual display are good for one use each. When the size changes, resize the existing display. From Android 15 QPR1 the projection ends when the screen locks: tell the person, and tell the display.
- **Sound** is `AudioPlaybackCapture` with `RECORD_AUDIO`, and apps can opt out of it.
- **Local network.** Apps that target API 37 need `ACCESS_LOCAL_NETWORK` at run time for all LAN traffic, WebRTC included. Play then wants a declaration. Phones must target 36 now and TVs 34, so targeting 36 avoids it for the moment. Use `NsdManager` for discovery, and never make discovery a condition: codes and QR codes work through the relay.
- **Encoder.** Hardware H.264, constrained baseline, low latency (`KEY_LATENCY`, `KEY_PRIORITY`), at most the size and rate in the receiver's `caps`.
- **Decoder.** Advertise what `MediaCodecList` says the hardware decodes at that size. A cheap stick that lists AV1 and stutters is worse than one that does not list it.
- **App Links** only work for hosts in the manifest. A self-hosted relay's links open the web sender in the browser, which offers `contrail://` as "Open in the app". Test that path.
- A TV sleeps. Keep the socket with a foreground service while the app is on screen, reconnect on wake with `hurry()`, and use `FLAG_KEEP_SCREEN_ON` only while the home screen or a cast is showing.

## Parts of the spec that apply

All of it, as sender and as receiver. Sections 8.4 (approval), 10.4 (`caps`) and 11 (session states) decide most of what people notice.

## How to test

```bash
bun spec/conformance/src/main.ts receiver "<the link your receiver shows>" --media <an MP4 URL>
bun spec/conformance/src/main.ts sender       # shows a link and a code for your sender app
```

Run both against emulators (phone, tablet, TV) from an instrumented test, so that CI does it. Give the app the relay by the address of your computer on its network, such as `192.168.1.5:8443`, which the emulator and the suite both reach. Not `10.0.2.2`: it ends up in the link, and only the emulator knows it. Then cast between your apps and the Linux receiver and web sender in all directions.

## Done means

- Phone to Linux receiver, web sender to Google TV emulator, and phone to TV emulator: mirror, MP4, HLS and a photo, with play, pause, seek and volume, and a second sender in sync.
- The conformance suite passes in both roles, in CI.
- Measured latency of a phone mirror on one network, with how you measured it. Target: under 100 ms.
- The Fire TV build has no Play services in it (check the dependency report) and runs on an AOSP TV emulator image.
- A list of what needs real devices, with steps to check it.

## Rules

- The protocol is in the core. Do not write your own version of any of it: no CBOR, no Noise, no pairing maths, no session rules. If the core lacks something, propose it in a pull request that touches only `core/` and `spec/`, with the conformance suite passing.
- License everything Apache-2.0. Do not copy, link or bundle GPL, LGPL or AGPL code. MIT, BSD, ISC, MPL-2.0 and OFL are fine. Keep their notices.
- Colours, type and spacing come from `design/tokens.json`. The brand colours are not final, so generate your platform's constants from that file at build time and never type a colour by hand.
- Use our icon (`design/icons`) and our words ("Send to Contrail"). Never Google's cast icon, never the Chromecast name in our own UI.
- Words people see follow the web sender (`apps/web/src/words.ts`): what went wrong, then what to do next. "Relay", "peer", "pairing" and "session" never appear.
- Protected video (Netflix, Disney+) cannot be cast by anyone outside those deals. Say so in the UI instead of showing a black screen.
- Keep the relay host in settings. `contrail.sh` is the default and may not be live yet, so test against a local relay.
- No accounts and no sign-in.
- British spelling, no em dashes. Comments only where the code would surprise someone.
- Commit and push after every change that works.
- Only say something works if you ran it. List what you could not test, and how to check it.
- Do not touch `spec/`, `core/`, `relay/`, `apps/web/` or other apps.
