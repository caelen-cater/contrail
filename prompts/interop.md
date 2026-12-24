# AirPlay and Google Cast backends

## Before you start

Contrail is an open source casting system. Anyone can put a screen, a video or a file on any display, on the same network or over the internet. The protocol, a shared Rust core, a self-hosted relay, a Linux receiver and a web sender exist and are tested. You add to that.

Read these first, in this order:

1. `README.md`: how to run what exists. Run it, so that you have seen a cast.
2. `docs/ARCHITECTURE.md`: the overview.
3. `spec/PROTOCOL.md`: the contract.
4. `docs/DECISIONS.md`: why things are the way they are.
5. `core/README.md`: the engine and its bindings.

6. `core/contrail-core/src/backend.rs`: the interface for other casting systems, with Contrail as the first backend and a pretend one in the tests.

## What to build

You own `interop/`: Rust crates that implement `contrail_core::backend::Backend`, so that Chromecasts and AirPlay devices appear in the same device list as Contrail displays, plus an optional AirPlay receiver for the Linux receiver. Apps opt in with a cargo feature. Nothing in the protocol changes. If it seems to have to, the interface is wrong: fix that in a pull request to `core/`.

**1. `interop/cast`: casting to Google Cast devices. Start here.**

- Discovery of `_googlecast._tcp`, and URL casts with the default media receiver: load, play, pause, seek, volume, stop, and status from the device as our `status`.
- Then mirroring with Cast Streaming (app `0F5096E8`, namespace `urn:x-cast:com.google.cast.webrtc`). It is not ordinary WebRTC. `openscreen` in Chromium's repositories has a specification and a reference implementation under a BSD licence.
- Read Google's terms before you start. They forbid using the Cast SDK to build something equivalent to it, so nothing here may use the SDK or its documentation-only parts. CASTV2 and openscreen are open.
- An independent sender may skip checking the device's certificate, but say what that means.

**2. `interop/airplay-send`: casting to AirPlay devices from systems other than Apple's.** URL casts first (`/play` and its control), with pairing where the device asks for it. Then find out whether mirroring is possible within our licence, and write down the answer either way.

**3. `interop/airplay-receive`: AirPlay to a Contrail receiver.** Off by default, and never in store builds.

- At the end of 2026 there was no video receiver for AirPlay under a permissive licence. UxPlay is GPL-3.0 and calls the status of its FairPlay library unclear, and the Rust crates that receive video are GPL or LGPL. None of them may be linked, bundled, ported or used as a source to copy from.
- What is allowed: run UxPlay as a separate program that the owner installs and switches on, show its window as a cast, and hand over between it and Contrail casts (section 11: one session at a time, takeover, status). Say clearly in the settings what it is and where it comes from.
- Sound only: the MIT licensed crates may be used directly.

**A Contrail receiver cannot appear as a Chromecast.** Google only lets certified devices do that. Do not build it, and do not promise it.

Protected media never works on any of these paths. Detect it and say so.

## Parts of the spec that apply

Section 10.5 and 11: what `status` and a session mean, so that a Chromecast behaves like any other display in an app. Section 17 for what may be logged.

## How to test

- Unit tests with recorded exchanges that you made yourself.
- A stand-in Cast device in the tests: openscreen's standalone receiver builds on Linux.
- Real devices, by hand: list model, firmware and result in `interop/DEVICES.md`. If you have none, say so, and give the owner a script that tests one device on their network and prints a report without personal data.
- `cargo test -p contrail-core` and the conformance suite have to stay green: they prove that the protocol did not move.

## Done means

- With the feature on, the core's `Hub` lists a Contrail receiver and a (stand-in) Chromecast together, and the same calls play a film on both.
- URL casts and mirroring to the stand-in Cast device pass in CI.
- `interop/README.md` says for each system what works, what cannot work and why, with sources and the licence of everything that was used.
- The Linux receiver, with the owner's own UxPlay installed, shows an iPhone's screen and goes back to its home screen afterwards. By hand, if you have an iPhone.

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
- Do not touch `spec/` or any app, except for a small, optional feature in `apps/receiver-linux/` for the AirPlay part. If you add a crate to the Cargo workspace outside `core/` and `apps/receiver-linux/`, copy its folder in the `wasm` stage of `relay/bun/Dockerfile` as well, because Cargo reads every member there, and check that `docker build -f relay/bun/Dockerfile -t contrail-relay .` still works.
- When you write "compatible with", use the other company's name as plain text. No logos.
