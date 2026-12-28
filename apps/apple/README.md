# Contrail for Apple TV, Mac, iPhone and iPad

One Xcode project, made by [XcodeGen](https://github.com/yonaskolb/XcodeGen) from `project.yml`, and one Swift package, `ContrailKit`, that the apps share.

| App | What it is for | State |
| --- | --- | --- |
| `TV/` | A display: the home screen, the question about somebody new, films, streams, pictures, files and mirrors, settings with the remote | Runs in the simulator, and passes the conformance suite there. Not yet tried on an Apple TV |
| `Mac/` | Shares a screen, a window, an app, a link or a file from the menu bar, and can be a display itself | Runs on GitHub's Macs, and passes the conformance suite in both roles. The system's picker needs a person, so sharing a real screen has not been tried: the tests share a picture and a tone made for it |
| `Phone/` | iPhone and iPad: shares the screen, photos, films, files, the camera and links, scans and takes typed codes, controls what is on, and can be a display itself. `Broadcast/` sends the screen before iOS 27, and `Share/` is "Send to Contrail" in the share sheet of other apps | Written, and not yet seen running |

## Build

You need a Mac with Xcode 26.6 or later, [Rust](https://rustup.rs), and `brew install xcodegen`. The first line takes a few minutes, and only has to run again when `core/` changes.

```bash
core/build-bindings.sh apple
```

```bash
apps/apple/scripts/generate.sh && open apps/apple/Contrail.xcodeproj
```

Choose the scheme `ContrailPhone`, `ContrailTV` or `ContrailMac` and press Run. A simulator needs nothing else.

### On a device, and for the stores

1. Put the ID of your team into `Signing.xcconfig`. It is the only line to change: the apps, their extensions and the keychain they share take their names from that file.
2. `scripts/signing.sh` says which names Apple's site needs with which capabilities, which Xcode sets up by itself when it signs, and what the server has to say so that links open in the app.
3. Generate the project again and run it on the device, or `scripts/archive.sh ContrailPhone` for an archive that Xcode's Organizer sends to TestFlight.

Make archives of the app for iPhone with Xcode 27 or later. An older one builds it as well, but without the part that sends the screen from inside the app.

## What is where

| In `ContrailKit/Sources` | |
| --- | --- |
| `ContrailKit` | The core with its sockets, clock and keychain. `DisplayModel` is a display, `SenderModel` and `DisplayLink` are somebody who shares. `Finder` and `Doorway` find each other on the network. `Words` has every sentence |
| `ContrailMedia` | `ScreenPlayer` plays what is cast, with AVFoundation and WebRTC. `MirrorPeer` and `FilePeer` send |
| `ContrailSky` | The living sky of the home screen, drawn with Metal |
| `ContrailLook` | Type, colours, the face of the home screen, the question, and `DisplayStage`, which takes the display from home through black to a cast and back |
| `contrail-probe` | The package without a screen, for tests |

What does not need Apple's frameworks builds on Linux too, and is tested there. A round there takes seconds, and on GitHub's Macs minutes. GitHub also runs short of machines with Apple's processors, which only the job for Apple TV needs: when that one was given up, *Re-run failed jobs* tries again.

```bash
core/build-bindings.sh && apps/apple/scripts/linux-core.sh && swift test --package-path apps/apple/ContrailKit
```

### Made by scripts

These are in the repository.

| Script | Makes | From |
| --- | --- | --- |
| `scripts/tokens.mjs` | `ContrailLook/Tokens.swift` | `design/tokens.json` |
| `scripts/sky-shader.mjs` | `ContrailSky/Resources/Sky.metal` | The WebGL shaders of the receiver for Linux |
| `scripts/sky-fixtures.mjs` | What the tests hold the sky against | The same receiver's almanac, palette, flights and noise |
| `scripts/icons.cjs` | The app icons | `design/icons` |
| `scripts/licences.sh` | `ContrailLook/Resources/Licences.txt` | The core's crates, WebRTC and Mona Sans |

The sky is the one of the receiver for Linux, so a change to it belongs there. Then run the two scripts. `scripts/sky-preview/preview.sh` paints it on a machine without Metal, by compiling the shader as C++.

## Test

```bash
apps/apple/scripts/build.sh ContrailMac generic/platform=macOS && apps/apple/scripts/try-mac.sh
```

```bash
apps/apple/scripts/build.sh ContrailTV 'generic/platform=tvOS Simulator' && apps/apple/scripts/try-tv.sh
```

```bash
apps/apple/scripts/build.sh ContrailPhone 'generic/platform=iOS Simulator' && apps/apple/scripts/try-phone.sh
```

They run the conformance suite against the apps, cast an MP4, a stream, a picture, a file and a mirror with sound from one to the other, and leave pictures in `apps/apple/build/pictures`. The second also presses the buttons of the remote (`TVTests`). They want [Bun](https://bun.sh), and films in `build/media`, which `bun scripts/media.ts make build/media` makes with ffmpeg. The second wants the Mac app built as well, because that is what casts.

Debug builds take commands on a port of their own machine when they are started with `CONTRAIL_PUPPET=9100`: `bun scripts/tell.ts 9100 state`. `Staged.swift` lists what else can be set, such as `CONTRAIL_HOUR=18.5` for a home screen in the evening. Release builds have none of it.

## Good to know

- **Who may be let in.** The Apple TV asks with buttons from the start, because whoever opened the app had its remote in their hand.
- **A Mac is two devices.** As a display it has keys of its own, so that a Mac can forget its displays and still be one.
- **The sound of a Mac goes along with its screen.** WebRTC knows only microphones, so `MirrorSound` plays the sound into an engine that is connected to no device. Nobody is asked for a microphone. The Mac plays the sound as well, unless it is muted.
- **WebRTC** is [LiveKit's build](https://github.com/livekit/webrtc-xcframework), because it also has one for Apple TV. Its classes begin with `LK`.
- **Pictures from a plain `http` address on the internet** are meant to be refused: Apple's rules make an exception for films only.
- **Protected video** cannot be cast by anyone outside the deals of its owners. The apps say so.
