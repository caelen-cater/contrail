# iPhone, iPad, Mac and Apple TV

This one needs a Mac with Xcode. Run the relay and the Linux receiver in containers or on another machine.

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

You own `apps/apple/`: one Xcode project (generated, so that it can be reviewed), SwiftUI, with a shared Swift package `ContrailKit` around the core.

**iPhone and iPad, both roles.** Send the screen, a link, a photo, a video or the camera. A share extension called "Send to Contrail". QR scanner in the app, typed codes, known displays. Receive on an iPad that stands somewhere as a display.

**Mac, both roles.** Menu bar app. Send a display, a window or an app with ScreenCaptureKit and its system picker (macOS 14 and later). Receive in a full-screen window.

**Apple TV, receiver.** Home screen, approval with the remote, mirrors, URL and file casts.

How to build it:

- The core comes through UniFFI, as the module `ContrailCore`. `core/build-bindings.sh apple` writes the Swift sources and a Swift package around an XCFramework for iOS, the simulators, macOS and tvOS. That part of the script has never been run, because there was no Mac: you are the first. If Xcode reports a clash between `RustBuffer(bytes:)` and `Data.bytes`, rename the parameter after generating: others have seen it, and Swift 6.4 on Linux does not.
- `core/contrail-ffi/README.md` has a complete example with `URLSession`. It compiles, but has not talked to a real socket yet. UniFFI is under MPL-2.0 and belongs in the app's list of licences.
- WebRTC: a current prebuilt XCFramework. `stasel/WebRTC` covers iOS and macOS, LiveKit's build also covers tvOS and visionOS. Ship its LICENSE and PATENTS files.
- Playback: AVPlayer. Port at least one of the receiver's home screens (`apps/receiver-linux/ui/screens`) to SwiftUI, with the start and end of a cast animated the way that is described in `apps/receiver-linux/ui/README.md`. tvOS has no web view, so nothing of the HTML can be reused there.

What an implementing engineer usually gets wrong here:

- **Screen capture changed in iOS 27.** ScreenCaptureKit now works inside the app (`SCContentSharingPicker`, `SCStream`, the `screen-capture` background mode, `NSScreenCaptureUsageDescription`), and ReplayKit's broadcast extension is deprecated. Use it from iOS 27, and the broadcast extension before that. Check the current documentation first: this was new at the end of 2026.
- **The broadcast extension** gets about 50 MB of memory (widely reported, not documented). Hardware H.264 only, never queue raw frames, and measure the core's share. It is a process of its own: it opens its own channel with the pairing from a shared keychain group. The protocol is built for that (sections 8.4 and 9.5).
- **Local network privacy.** `NSLocalNetworkUsageDescription` and `NSBonjourServices` with `_contrail._tcp` go into the app's Info.plist, not the extension's. Use `NWBrowser` and `NWListener`, not the core's own multicast: raw multicast needs an entitlement that Apple grants by request. The simulator enforces none of this. Plain `ws` to an address on the LAN needs `NSAllowsLocalNetworking`.
- **Universal links** only work for domains in the signed entitlement, and Apple's servers have to be able to fetch the association file. A link to a self-hosted relay therefore opens the web sender, which offers `contrail://` as "Open in the app". Test that path.
- **tvOS** may delete anything except the keychain and a small amount of `UserDefaults`. Keys belong in the keychain.
- AirPlay from Contrail to Apple's own devices uses the system's route picker. Do not write an AirPlay sender here: `interop.md` looks at that.

## Parts of the spec that apply

All of it, as sender and as receiver. Sections 8.4 (approval, guests), 9.5 (several channels for one device), 10.4 (`caps`) and 11 (session states) need the most care.

## How to test

```bash
bun spec/conformance/src/main.ts receiver "<the link your receiver shows>" --media <an MP4 URL>
bun spec/conformance/src/main.ts sender       # shows a link and a code for your sender app
```

Bun runs on macOS. Run both against the simulators from an XCTest, so that CI on a macOS runner does it. Screen capture does not work in the simulator: feed a test pattern in there, and test the real thing on a device.

## Done means

- iPhone, Mac and web sender each cast to the Apple TV simulator and to the Linux receiver: mirror, MP4, HLS and a photo, with play, pause, seek and volume, and a second sender in sync.
- The conformance suite passes in both roles, in CI.
- Memory of the broadcast extension while mirroring at 1080p30, measured on a device, stays under 40 MB.
- Measured latency of an iPhone mirror on one network, with how you measured it. Target: under 100 ms.
- A list of what needs real devices or an App Store review, with steps to check it.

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
