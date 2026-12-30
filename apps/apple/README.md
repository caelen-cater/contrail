# Contrail for Apple TV, Mac, iPhone and iPad

![Five screens of the app for iPhone: the displays it knows, a code being typed in the evening light, the display's question, a shared screen, and a film in the dark appearance](../../docs/apple/iphone.webp)

![An iPad that controls a film, and an iPad that is a display at sunset](../../docs/apple/ipad.webp)

![A Mac that is a display, and the panel of the Mac app with three displays to choose from](../../docs/apple/mac.webp)

One Xcode project, made by [XcodeGen](https://github.com/yonaskolb/XcodeGen) from `project.yml`, and one Swift package, `ContrailKit`, that the apps share.

| App | What it is for | State |
| --- | --- | --- |
| `TV/` | A display: the home screen, the question about somebody new, films, streams, pictures, files and mirrors, settings with the remote | Runs in the simulator, and passes the conformance suite there. The Mac app, the app for iPhone and the page that sends have cast everything to it. Its living sky is drawn there too, by day and by night, in rain and above the clouds. Not yet tried on an Apple TV |
| `Mac/` | Shares a screen, a window, an app, a link or a file from the menu bar, and can be a display itself | Runs on GitHub's Macs, passes the conformance suite in both roles, and has cast everything to an Apple TV, an iPad and the receiver for Linux. The system's picker needs a person, so sharing a real screen has not been tried: the tests share a picture and a tone made for it |
| `Phone/` | iPhone and iPad: shares the screen, photos, films, files, the camera and links, scans and takes typed codes, controls what is on, and can be a display itself. `Broadcast/` sends the screen before iOS 27, and `Share/` is "Send to Contrail" in the share sheet of other apps | Runs in the simulators of an iPhone and an iPad, passes the conformance suite there in both roles, and has cast everything to an Apple TV, a Mac and the receiver for Linux. A simulator has no camera and cannot send its screen, so the scanner, the camera, both ways to send the screen and the extension in `Broadcast/` have not run yet: that takes a real iPhone |

## Build

You need a Mac with Xcode 26.6 or later, [Rust](https://rustup.rs) and [Homebrew](https://brew.sh). Once, these fetch XcodeGen, the compiler for Metal, which a new Xcode does not have, and the parts of Rust for each of Apple's systems:

```bash
brew install xcodegen
```

```bash
xcodebuild -downloadComponent MetalToolchain
```

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios aarch64-apple-tvos aarch64-apple-tvos-sim aarch64-apple-darwin x86_64-apple-darwin
```

Then build the core, which takes a few minutes and only has to be done again when `core/` changes, and open the project:

```bash
core/build-bindings.sh apple
```

```bash
apps/apple/scripts/generate.sh && open apps/apple/Contrail.xcodeproj
```

Choose the scheme `ContrailPhone`, `ContrailTV` or `ContrailMac` and press Run. A simulator needs nothing else.

### On a device

1. Put the ID of your team into `Signing.xcconfig`. It is the only line to change: the apps, their extensions and the keychain they share take their names from that file.
2. Run `scripts/signing.sh`. It says which names Apple's site needs with which capabilities, which Xcode sets up by itself when it signs, and what the server has to say so that links open in the app.
3. Generate the project again, because a signed app for the Mac asks for the keychain that never leaves it (`Signed.yml`), and run it on the device.

### For the stores

`scripts/archive.sh ContrailPhone` makes an archive that Xcode's Organizer sends to TestFlight. `ContrailTV` and `ContrailMac` work the same way. Make the one for iPhone with Xcode 27 or later: an older one builds it as well, but without the part that sends the screen from inside the app.

| Before the first upload | |
| --- | --- |
| **Encryption** | App Store Connect asks about it with every version, and only you can answer. Contrail brings encryption of its own, beside the system's: the Noise protocol with X25519 and ChaCha20-Poly1305 in the core, and DTLS-SRTP in WebRTC. All of it is standard and published, and the source is open. Whether that is exempt depends on where you offer the apps, and [Apple says how to find out](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations). To answer once and for all, put `ITSAppUsesNonExemptEncryption` with your answer into `project.yml`, beside `NSBonjourServices` |
| **The background mode `screen-capture`** | It is new with iOS 27, and App Store Connect refused uploads that have it when it was new. Others report that this has been put right. An upload to TestFlight shows it, and nothing else does. If it is refused, take `UIBackgroundModes` out of `project.yml` and send the screen with the extension until it is not |
| **The texts of the questions** | `project.yml` has them: the network, the camera and the screen. A reviewer reads whether each says what it is for |
| **Notes for the reviewer** | An app that shares needs a display. Say that the app for Mac or iPad is one, under *Use this Mac as a display* and *Use this iPad as a display*, and that nobody needs an account. The app for Apple TV shows its code by itself. Any browser can share to it from [contrail.sh](https://contrail.sh) |
| **Privacy** | No data is collected, which `Shared/PrivacyInfo.xcprivacy` says too. The weather asks Open-Meteo for the town that the owner of a display has typed |

## What is where

| In `ContrailKit/Sources` | |
| --- | --- |
| `ContrailKit` | The core with its sockets, clock and keychain. `DisplayModel` is a display, `SenderModel` and `DisplayLink` are somebody who shares, and `Sharing` is what they are showing, from the choice to the end. `SendView` is everything that a screen of theirs says, as one value. `Finder` and `Doorway` find each other on the network, and `FileDrawer` reads the files of the other device. `Words` has every sentence |
| `ContrailMedia` | `ScreenPlayer` plays what is cast, with AVFoundation and WebRTC. `MirrorPeer` and `FilePeer` send, and `CameraShare` is the camera. No more than three pictures wait for the encoder, because the extension has no memory for a queue |
| `ContrailSky` | The sky: which finished pictures make an hour, what the words in front of them wear, and when the living sky comes out from behind them. See [The sky](#the-sky) |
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
| `scripts/icons.cjs` | The app icons | `design/icons` |
| `scripts/licences.sh` | `ContrailLook/Resources/Licences.txt` | The core's crates, WebRTC and Mona Sans |

`project.yml` takes the names and the team from `Signing.xcconfig`. The apps' parts are in `Phone/`, `Broadcast/`, `Share/`, `TV/` and `Mac/`.

## The sky

It is the one of every other display, and nothing of it is kept here. `scripts/sky.sh` copies it into the apps while Xcode builds them.

| | Where it is from | Where it is seen |
| --- | --- | --- |
| Finished pictures of a display, for every weather and from two places | `apps/receiver-linux/ui/screens/sky/stills` | On every display, at once |
| Quiet pictures of a fair sky | `apps/web/skies` | Behind the app's own screens on an iPhone and an iPad, and in the small picture of a display on both and on a Mac. They stay pictures: words and a card stand on them, and a device in the hand has better uses for its battery |
| The living sky: a page, the scene that all displays have, and the engine | `apps/android/shared/src/main/assets/sky`, `apps/receiver-linux/ui/screens/sky/scene` and `sky/src` | As a display, a few seconds after the picture: in a web view on an iPhone, an iPad and a Mac, and without one on an Apple TV |

`SkyStage` decides, and `SkyView` shows. The living sky comes out from behind its picture when the device has 3 GB of memory, is neither saving its battery nor too hot, when nobody has asked for less motion, and when its graphics card keeps up, which the page finds out by itself. When one of these changes the picture comes back first, and then the page is closed. It is closed for a cast as well, and when the app is in the background. A card that was too slow is not asked again until the app or the system is another one.

`SkyWindow` is the web view. It is given one folder of the app under an address of its own, with a policy that forbids everything else, so it has no way to a network. It takes no touches and no keys, and talks to the app over one message port, in the words of `page.js`.

An Apple TV has no web view. There the same page and the same engine run in JavaScriptCore, and [`ContrailGL`](ContrailGL) draws with Metal what they ask WebGL for. Its programs are translated when the app is built, so that has to be made once, and again after a change of the sky:

```bash
brew install glslang spirv-cross
```

```bash
bun apps/apple/ContrailGL/tools/make.mjs && apps/apple/scripts/generate.sh
```

An Apple TV app that was built without it shows the finished pictures only.

The numbers of the finished pictures (`Sun`, `SkyWorld`, `SkyStills`, `SkyLook`, `Ink`) are held to the display for Linux by `ContrailSkyTests`, which reads the answers that `node apps/android/tools/sky.mjs` has written down.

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

They run the conformance suite against the apps, cast an MP4, a stream, a picture, a file and a mirror with sound from one to the other, break the connection in the middle of a file and of a mirror, and leave pictures in `apps/apple/build/pictures`. The second also presses the buttons of the remote (`TVTests`). The third does the same with an iPhone and an iPad, touches the app as a person would (`PhoneTests`), sends a film from the system's share sheet, and photographs every scene (`Phone/Gallery.swift`) by day and by night, with very large type and on its side. They want [Bun](https://bun.sh), and films in `build/media`, which `bun scripts/media.ts make build/media` makes with ffmpeg. The second and the third want the Mac app built as well, because it is at the other end.

`scripts/try-linux.sh <contrail-receiver>` casts all of that to the [receiver for Linux](../receiver-linux), from the Mac app, from an iPhone's simulator and from the page that sends, and lets two of them control one film. GitHub's Macs are too small for a simulator beside a Linux, and the part with the iPhone passes there on some days only, so it runs when somebody asks for it: `gh workflow run apple.yml -f only=linux`. The display is a Linux inside of your Mac, for which it wants [Lima](https://lima-vm.io), and the program is one that was built on Ubuntu 24.04 for the same processor. `scripts/try-memory.sh` measures what the extension in `Broadcast/` takes, in a program of its own.

`scripts/try-sky.sh` is for the living sky, which all the others leave out: on the Mac, an iPad and an iPhone it waits until the sky is there, tries to reach a network and other files from its page, sees that it is gone while a film plays, and that it comes back. `scripts/try-tv-sky.sh` does the same with an Apple TV's simulator, in five weathers and hours.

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
| The memory of the extension | See the table below for what it takes on a Mac. In Xcode, attach to `ContrailBroadcast` while an iPhone from before iOS 27 sends its screen, and read it there |
| The keychain of a signed Mac app | Sign the app, share to a display and quit. `security dump-keychain ~/Library/Keychains/login.keychain-db \| grep sh.contrail` then finds nothing, because the keys are in the keychain that stays on this Mac |
| A network that the app may not use | Answer the system's question with *Don't Allow*. The list of displays then says why it is short, with a button to the settings, and a code of a display without a site ends in the same advice |
| The living sky | Use a Mac, an iPad and an iPhone as a display and wait for a minute: the picture gives way to a sky that moves. In Xcode's debug area, `sky:` says which step the graphics card manages and what a frame takes. On the screen of a rented Mac nothing can be seen of what a page draws with the graphics card, so there WebKit was asked for its picture. Then leave it on for an hour, with and without its charger, and feel how warm it gets |
| Delay | Film a stopwatch on the phone and its picture on the display together, at 240 pictures a second, and subtract |

### What was measured without one

| What | Result | How |
| --- | --- | --- |
| Delay of a mirror | Between 18 and 66 ms in four runs, at 30 pictures a second, and from the Mac app 30 ms. In a fifth the simulator stumbled at the start, and the picture stayed half a second behind, because WebRTC keeps it together with a sound that comes late | From an iPhone's simulator to an Apple TV's on one Mac with Apple's processor. Each picture of the test carries the time at which it was drawn, and the display reads it as soon as it is decoded (`TimeCode`). What a real screen takes to be captured and a television to show it comes on top |
| The same from the Mac app to the receiver for Linux | 38 ms in the middle in the latest run, at 26 pictures a second, and up to 566 ms in others | With `scripts/try-linux.sh`. An Intel Mac encodes, decodes and runs the Linux with four cores, and at times that is more than they can do. The two clocks are compared first |
| The living sky as a display | On the Mac it draws by itself, in the step *good* and after half a minute in *best*, 33 ms from picture to picture. It is there 35 s after the first start of the app and 22 to 31 s after later ones. The simulators of an iPad and an iPhone manage *low*, or, on a bad day, only the plainest step, which the app does not show. Its two processes hold 370 to 530 MB, and 50 to 160 of those are left while a film plays. In an Apple TV's simulator it comes out by itself after some 20 s, with 33 ms from picture to picture, and is there again 30 s after a film. What it takes of a card is in [`ContrailGL`](ContrailGL#what-was-measured) | `scripts/try-sky.sh`, on a Mac with Apple's processor inside of another one, whose card is slower than a real one's |
| Memory of the extension that sends the screen | 25 MB while it sends, of which the core has 0.7 MB and one picture of the test 5 MB. At one moment, before the encoder kept up, it was between 34 and 47 MB, with several such pictures at once. On an iPhone they are the system's and not the extension's | `scripts/try-memory.sh`, on an Intel Mac that has to encode with its processor. An iPhone has an encoder for that. The system ends the extension at about 50 MB |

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
