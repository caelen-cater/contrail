# Contrail for Apple TV, Mac, iPhone and iPad

![Five screens of the app for iPhone: what to share, a code being typed at sunset, the display's question, a shared screen, and a film in the dark appearance](../../docs/apple/iphone.webp)

![An iPad that controls a film, and an iPad that is a display](../../docs/apple/ipad.webp)

One Xcode project, made by [XcodeGen](https://github.com/yonaskolb/XcodeGen) from `project.yml`, and one Swift package, `ContrailKit`, that the apps share.

| App | What it is for | State |
| --- | --- | --- |
| `TV/` | A display: the home screen, the question about somebody new, films, streams, pictures, files and mirrors, settings with the remote | Runs in the simulator, and passes the conformance suite there. Not yet tried on an Apple TV |
| `Mac/` | Shares a screen, a window, an app, a link or a file from the menu bar, and can be a display itself | Runs on GitHub's Macs, and passes the conformance suite in both roles. The system's picker needs a person, so sharing a real screen has not been tried: the tests share a picture and a tone made for it |
| `Phone/` | iPhone and iPad: shares the screen, photos, films, files, the camera and links, scans and takes typed codes, controls what is on, and can be a display itself. `Broadcast/` sends the screen before iOS 27, and `Share/` is "Send to Contrail" in the share sheet of other apps | Runs in the simulators of an iPhone and an iPad, and passes the conformance suite there in both roles. A simulator has no camera and cannot send its screen, so the scanner, the camera, both ways to send the screen and the extension in `Broadcast/` have not run yet: that takes a real iPhone |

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
| `ContrailKit` | The core with its sockets, clock and keychain. `DisplayModel` is a display, `SenderModel` and `DisplayLink` are somebody who shares, and `Sharing` is what they are showing, from the choice to the end. `SendView` is everything that a screen of theirs says, as one value. `Finder` and `Doorway` find each other on the network. `Words` has every sentence |
| `ContrailMedia` | `ScreenPlayer` plays what is cast, with AVFoundation and WebRTC. `MirrorPeer` and `FilePeer` send, and `CameraShare` is the camera |
| `ContrailSky` | The living sky of the home screen, drawn with Metal |
| `ContrailLook` | Type, colours, `Paper` with the card, its buttons and its lines, `Icon`, `CodeLine` to type a code on, the face of the home screen, the question, and `DisplayStage`, which takes the display from home through black to a cast and back |
| `contrail-probe` | The package without a screen, for tests |

What does not need Apple's frameworks builds on Linux too, and is tested there. A round there takes seconds, and on GitHub's Macs minutes. GitHub also runs short of machines with Apple's processors, which the jobs for Apple TV and for iPhone and iPad need: when that one was given up, *Re-run failed jobs* tries again.

```bash
core/build-bindings.sh && apps/apple/scripts/linux-core.sh && swift test --package-path apps/apple/ContrailKit
```

### Made by scripts

These are in the repository.

| Script | Makes | From |
| --- | --- | --- |
| `scripts/tokens.mjs` | `ContrailLook/Tokens.swift` | `design/tokens.json` |
| `scripts/sky-shader.mjs` | `ContrailSky/Resources/Sky.metal` | The WebGL shaders of the painted sky, `sky/painted` |
| `scripts/sky-fixtures.mjs` | What the tests hold the sky against | Its almanac, palette, flights and noise |
| `scripts/icons.cjs` | The app icons | `design/icons` |
| `scripts/licences.sh` | `ContrailLook/Resources/Licences.txt` | The core's crates, WebRTC and Mona Sans |

`project.yml` takes the names and the team from `Signing.xcconfig`. The apps' parts are in `Phone/`, `Broadcast/`, `Share/`, `TV/` and `Mac/`.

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

They run the conformance suite against the apps, cast an MP4, a stream, a picture, a file and a mirror with sound from one to the other, and leave pictures in `apps/apple/build/pictures`. The second also presses the buttons of the remote (`TVTests`). The third does the same with an iPhone and an iPad, touches the app as a person would (`PhoneTests`), sends a film from the system's share sheet, and photographs every scene (`Phone/Gallery.swift`) by day and by night, with very large type and on its side. They want [Bun](https://bun.sh), and films in `build/media`, which `bun scripts/media.ts make build/media` makes with ffmpeg. The second and the third want the Mac app built as well, because it is at the other end.

Debug builds take commands on a port of their own machine when they are started with `CONTRAIL_PUPPET=9100`: `bun scripts/tell.ts 9100 state`. `Staged.swift` lists what else can be set, such as `CONTRAIL_HOUR=18.5` for a home screen in the evening. Release builds have none of it.

### What only a real device can show

None of this has been tried yet.

| What | How to check it |
| --- | --- |
| The screen of an iPhone on iOS 27 | Open the app with a display, press *Share this screen* and choose the whole screen. Go to other apps, turn the phone, play music. The picture has to follow, upright and with sound, until *Stop sharing* or the system's own button |
| The same before iOS 27 | It opens the system's question with Contrail chosen. In Xcode, attach to `ContrailBroadcast` while it sends and read its memory: the system ends it at about 50 MB |
| The scanner | Read the code of a television from the sofa, and one on a phone from close by |
| The camera | Both sides, the phone held upright and on its side |
| Links of contrail.sh that open the app | Those that begin with `contrail://` are tested. The others need the team in `Signing.xcconfig` and what `scripts/signing.sh` prints on the server. Then scan the code of a display with the system's camera |
| Displays on the network | `scripts/try-nearby.sh` tries it with two apps on one Mac, but GitHub's Macs carry no Bonjour and it says so there. Run it on your own Mac, then use two devices on one Wi-Fi. A display that is there appears under *Your displays*, with *New* when it needs its code. Switch the internet off and type the code |
| Delay | Film a stopwatch on the phone and its picture on the display together, at 240 pictures a second, and subtract |

## Good to know

- **The screen of an iPhone** cannot be sent from a simulator. The tests send a picture made for it, with a tone (`CONTRAIL_PATTERN=1`). From iOS 27 the app sends the real one with ScreenCaptureKit, and before that the extension in `Broadcast/` does, which the system starts from its own button and gives about 50 MB of memory.
- **The extensions are the same device to a display** as the app: they read its keys from a keychain that the three share. The app leaves the display that is in use there before the system's button is pressed.
- **A file ends when its app does.** It comes from the device, so the app says to keep it open and keeps the screen on. A link plays on by itself.
- **iOS calls every iPhone "iPhone"** when an app asks for its name. People can give it another one in the settings, and displays show that.
- **Links of a self-hosted site** open the web page, because Apple only opens those of domains that the app was signed with. The page offers "Open in the app", which is a `contrail://` link.
- **Who may be let in.** The Apple TV asks with buttons from the start, because whoever opened the app had its remote in their hand.
- **A Mac is two devices.** As a display it has keys of its own, so that a Mac can forget its displays and still be one.
- **The sound of a Mac goes along with its screen.** WebRTC knows only microphones, so `MirrorSound` plays the sound into an engine that is connected to no device. Nobody is asked for a microphone. The Mac plays the sound as well, unless it is muted.
- **WebRTC** is [LiveKit's build](https://github.com/livekit/webrtc-xcframework), because it also has one for Apple TV. Its classes begin with `LK`.
- **Pictures from a plain `http` address on the internet** are meant to be refused: Apple's rules make an exception for films only.
- **Protected video** cannot be cast by anyone outside the deals of its owners. The apps say so.
