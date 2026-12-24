# Roku receiver

## Before you start

Contrail is an open source casting system. Anyone can put a screen, a video or a file on any display, on the same network or over the internet. The protocol, a shared Rust core, a self-hosted relay, a Linux receiver and a web sender exist and are tested. You add to that.

Read these first, in this order:

1. `README.md`: how to run what exists. Run it, so that you have seen a cast.
2. `docs/ARCHITECTURE.md`: the overview.
3. `spec/PROTOCOL.md`: the contract.
4. `docs/DECISIONS.md`: why things are the way they are.
5. `core/README.md`: the engine and its bindings.

You cannot use the core: BrightScript cannot load it. This is the one app that implements the protocol itself, so the conformance suite is your best friend. `spec/vectors/` has test vectors for every single step.

## What to build

You own `apps/roku/`: a Roku channel in BrightScript and SceneGraph that is a receiver for URL casts (`modes: ["url"]`): MP4, HLS and DASH video, sound and pictures. No mirroring and no file casts over a data channel: Roku has no WebRTC. Files still work from native apps on the same network, which serve them over HTTP (section 13).

- A home screen with the code in two groups, a QR code (made on the device), the site to open and the name. One of the designs in `apps/receiver-linux/ui/screens`, or a good relation of it. The start and end of a cast are animated, smooth and quick.
- Approval with the remote. A Roku always has one, so method `screen`.
- Settings: name, relay, who can cast, remembered devices.
- Certification rules: read the current Roku checklist first. Launching a channel from another app through ECP is against Roku's rules, so do not design for it: the channel has to be open, or be the screensaver, for someone to cast to it. Say so in the UI and in the README.

**Cryptography is the hard part. Do it first, before any screen.**

- Built in: SHA-256 and SHA-512 (`roEVPDigest`), HMAC (`roHMAC`), Ed25519 signatures (`roDSA`, OS 10.5 and later), AES. Not built in: X25519, ChaCha20-Poly1305 and ristretto255.
- The protocol needs X25519 and ChaCha20-Poly1305 for every channel, and ristretto255 for typed codes. Write them in BrightScript with `LongInteger` arithmetic, in a task node, and check them against `spec/vectors/`.
- Measure on the slowest Roku you can get. A handshake has 10 seconds for each step (section 16) and three scalar multiplications for the receiver. If it takes more than 3 seconds, look for the reasons, and then write up a proposal instead of a workaround: for example a second handshake name (`p` in `hs.1`, section 9.1) with a suite that Roku has built in. It goes through a pull request to `spec/` with the security trade-off spelled out. A suite without forward secrecy is a decision for the owner.
- Typed codes can come second. The QR code needs no ristretto255.

**The connection.** `roWebSocket` exists from Roku OS 16.0 and speaks `wss`. Before that there is only `roStreamSocket` without TLS, so older devices cannot reach a relay. They can still take direct connections on the local network (section 6), and their QR code has an empty `r` and an `a` (section 8.2). Decide with numbers which OS versions are worth supporting.

**Discovery.** Try to join the multicast group with `roDatagramSocket` and answer mDNS. If Roku does not allow it, leave discovery out: the protocol works without.

## Parts of the spec that apply

Sections 2 to 5 as a receiver, 6, 8, 9, 10 and 11 without `rtc.*` and `file`, and 14. Section 14 matters more for you than for others: a Roku stays on an old version for years.

## How to test

```bash
bun spec/conformance/src/main.ts vectors                                             # what the vectors say
bun spec/conformance/src/main.ts receiver "<the link on the screen>" --media <an MP4 URL>
```

- Run your implementation of the vectors on the device, or in a BrightScript interpreter such as `brs` or `brighterscript`'s tools if they cover what you need (check their licences).
- The web sender in a browser is a real sender: use it by hand at every step.
- You need a Roku in developer mode for anything real. Without one, get as far as the interpreter allows and say exactly what was not tested.

## Done means

- All vectors pass on a device, with the time each operation takes on the model you used.
- Scan, approve, cast an MP4 and an HLS stream from the web sender, with play, pause, seek and volume, a second sender in sync, and back to the home screen.
- `conformance receiver` passes on a device. Tests for modes that you do not list are skipped by the suite, not failed.
- It survives a week on the home screen: codes rotate, the relay reconnects, memory stays flat.
- The channel passes Roku's static analysis.

## Rules

- The protocol is the contract, and `spec/` belongs to everyone. If it is wrong or missing something, propose the change in a pull request that touches only `spec/` and `core/`, with the conformance suite passing.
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
- Do not touch `spec/`, `core/`, `relay/` or other apps.
