# Desktop: Windows and Linux

## Before you start

Contrail is an open source casting system. Anyone can put a screen, a video or a file on any display, on the same network or over the internet. The protocol, a shared Rust core, a self-hosted relay, a Linux receiver and a web sender exist and are tested. You add to that.

Read these first, in this order:

1. `README.md`: how to run what exists. Run it, so that you have seen a cast.
2. `docs/ARCHITECTURE.md`: the overview.
3. `spec/PROTOCOL.md`: the contract.
4. `docs/DECISIONS.md`: why things are the way they are.
5. `core/README.md`: the engine and its bindings.

6. `apps/receiver-linux/`: the Linux receiver. Its `media`, `director` and `app` modules are the ones you want on Windows as well.

## What to build

You own `apps/desktop/`: a Tauri 2 app for Windows and Linux that sends and receives.

- **Send** a screen, a window, a tab-sized region, a file or a link. Lives in the tray. Opens `https://<relay>/c/...` and `contrail://` links. Typed codes, displays found on the network, and known displays. Hotkey to stop.
- **Receive** in a full-screen window, with the same home screens as the Linux receiver.
- "Send to Contrail" in the context menu of the file manager on both systems.

How to build it:

- Everything that touches the protocol, capture and media is Rust. The web view is for the interface only. **On Linux it has to be:** WebKitGTK is built without WebRTC, so the web view cannot send or receive anything.
- To share code with the Linux receiver, move its `media`, `director` and `view` modules into a crate of their own (`apps/receiver-linux/crates/` or similar). Do that first, as a pull request of its own that changes no behaviour, with `e2e/` passing.
- **Linux capture**: the ScreenCast portal through `ashpd`, then `pipewiresrc` with the file descriptor it gives and `target-object` set to the serial, not the node ID. Keep the `restore_token` (good for one use) so that people are asked once. Ask for the cursor: it is hidden by default. The portal carries no sound, so take the monitor of the default output from PipeWire separately. The `ScreenCast` portal is missing on some X11 desktops: fall back to `ximagesrc` there.
- **Windows capture**: Windows.Graphics.Capture, through the `windows-capture` crate or `d3d11screencapturesrc capture-api=wgc`. Taking away the yellow border needs Windows 11 and consent. Sound with `wasapi2src loopback=true`.
- **Encoding**: hardware first (VA-API, NVENC, AMF, Media Foundation), then x264 or OpenH264. x264 is GPL: do not bundle it. Constrained baseline, no B-frames, zero latency, and forced key frames on request. Send with `webrtcbin`, and set the transport-wide congestion control extension by hand: `webrtcbin` leaves it out of what it writes (see `apps/receiver-linux/crates/media/src/mirror.rs` for the receiving side of the same problem). Adapt the bitrate to the feedback, for example with `rtpgccbwe` from gst-plugins-rs.
- **Installers**: MSI or NSIS on Windows with the GStreamer libraries that are needed and no others, and on Linux a Flatpak and a `.deb`. Check the licence of every GStreamer plugin that you ship.

## Parts of the spec that apply

All of it, as sender and as receiver. Section 6 (racing a direct connection against the relay) and section 13 (serving a file over HTTP on the LAN) are used by native apps like yours and by nobody in a browser.

## How to test

```bash
bun spec/conformance/src/main.ts sender                      # shows a link and a code for your app
bun spec/conformance/src/main.ts receiver "<your link>" --media <an MP4 URL>
cd e2e && bun src/run.ts                                     # has to keep passing after you move code
```

For Linux, extend `e2e/`: your app in Xvfb or a headless compositor with a portal stand-in, sending the test pattern to the Linux receiver, checked by the decoded pictures and the latency. For Windows, a GitHub Actions job on `windows-latest` that builds, runs the unit tests, runs the conformance suite in both roles and mirrors the desktop of the runner to a headless receiver.

## Done means

- Linux to Linux, Windows to Linux and web to Windows: mirror with sound, MP4, HLS and a local file, with a second sender in sync.
- The conformance suite passes in both roles on both systems, in CI.
- Measured latency on one network under 100 ms, with how you measured it and which encoder was used.
- Installers that work on a clean Windows 11 and a clean Ubuntu, checked in a virtual machine.
- A list of what needs real hardware (GPU encoders, several monitors, HDR), with steps to check it.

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
- Do not touch `spec/`, `core/`, `relay/`, `apps/web/` or other apps, except for the one pull request that moves shared code out of `apps/receiver-linux/`. If you add a crate to the Cargo workspace outside `core/` and `apps/receiver-linux/`, copy its folder in the `wasm` stage of `relay/bun/Dockerfile` as well, because Cargo reads every member there, and check that `docker build -f relay/bun/Dockerfile -t contrail-relay .` still works.
