# Contrail for Android

| App | State |
| --- | --- |
| `:phone`, for phones and tablets | Shares the screen, the camera, photos, files and links, and can be a display itself. Tested on emulators, not yet on a real device |
| `:tv`, for Google TV, Android TV and Fire TV | Receives screens, links, files and photos. Tested on emulators, not yet on a real television |

![The home screen of a television, from the ground in the evening and above the clouds by day](../../docs/phone/television.webp)

![Five screens of the phone app: the first start, the displays it knows, a shared screen, a film, and what to share, in the evening and in the dark](../../docs/phone/phone.webp)

![The app on a tablet, by day and at dusk](../../docs/phone/tablet.webp)

One television app serves all televisions, because nothing in it needs Google Play services. New Fire TV Sticks run Vega OS, which cannot run Android apps at all, so there will be none for them.

## Build it

You need Java 21, the Android SDK, and [Rust](https://rustup.rs). The core comes first:

```bash
sdkmanager "platforms;android-37.2" "build-tools;37.0.0" "ndk;29.0.14206865"
```

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
```

```bash
cargo install --locked cargo-ndk --version 4.1.2
```

```bash
ANDROID_NDK_HOME=$ANDROID_HOME/ndk/29.0.14206865 core/build-bindings.sh android
```

Then the app, for a television:

```bash
cd apps/android && ./gradlew :tv:assembleDebug
```

```bash
adb install -r tv/build/outputs/apk/debug/tv-universal-debug.apk
```

For a phone or a tablet:

```bash
cd apps/android && ./gradlew :phone:assembleDebug
```

```bash
adb install -r phone/build/outputs/apk/debug/phone-universal-debug.apk
```

It uses `contrail.sh`. For a server of your own, press OK on the home screen of the television, or open the settings of the phone, and choose **Server**. An address on your own network, such as `192.168.1.5:8443`, may have a certificate that it made itself.

`./gradlew :tv:assembleRelease` gives one file for each processor, of 18 to 29 MB, 5 of which are the sky. They have no signature until there is a key for one:

```bash
keytool -genkeypair -keystore contrail.jks -alias contrail -keyalg RSA -keysize 4096 -validity 10000
```

```bash
CONTRAIL_KEYSTORE=$PWD/contrail.jks CONTRAIL_KEYSTORE_PASSWORD=... ./gradlew :tv:assembleRelease
```

Keep that file and its password safe, and out of the repository. An app can only be updated with the key it was first published with.

GitHub signs both apps with it once the repository has these secrets: `ANDROID_KEYSTORE_BASE64` (`base64 -w0 contrail.jks`), `ANDROID_KEYSTORE_PASSWORD`, and `ANDROID_KEY_ALIAS` if it is not `contrail`. Until then the builds in the artifacts `tv-apk` and `phone-apk` of a run are signed for tests, which a phone installs and no shop takes.

### Links that open the app

`contrail://` links open the app everywhere. Links such as `https://contrail.sh/c/...` do so as soon as that server vouches for the app, with the package `sh.contrail.app` and the SHA-256 fingerprint of the key it is signed with (`keytool -list -v -keystore contrail.jks`):

```json
[{ "relation": ["delegate_permission/common.handle_all_urls"], "target": { "namespace": "android_app", "package_name": "sh.contrail.app", "sha256_cert_fingerprints": ["AB:CD:..."] } }]
```

Links of any other server open its page, which offers **Open in the app**.

## Where things are

| Folder | What is in it |
| --- | --- |
| `core` | The Kotlin half of the bindings, which `core/build-bindings.sh` writes. Nothing is kept here |
| `engine` | A whole receiver without its pixels, `ReceiverHost`, and everything that a person can do to show something on a display, `sending/Desk`. Also the sockets, the server for devices nearby, the settings, the weather and who is on the display when. Plain Kotlin, so all of it runs and is tested on a computer |
| `sky` | Which finished pictures make the sky of a moment, and what a picture is like behind words. Plain Kotlin as well, and held to the home screen of the receiver for Linux: `tools/sky.mjs` writes down what that one does, and a test compares |
| `shared` | What needs Android: keys, the network, Media3, WebRTC, the type and the colours, the screens of a display, and the sky behind them (`sky`, with its page in `assets/sky`) |
| `tv` | The television app: the remote and the settings |
| `phone` | The phone and tablet app: its screens (`ui`), the service that films the screen, and this device as a display |
| `e2e` | The apps on an emulator, with a real server, real browsers, the receiver for Linux, a remote and a finger |

`ReceiverHost` has the shape of `app.rs` in the receiver for Linux. One thread owns the engine. It tells the player what to do, `Director` decides when the display changes hands, and `View` is what the screens show. The screens go from home to a cast through black, and the video is put in place only while they say that they are black.

`Desk` has the shape of the [desktop app's sender](../desktop/crates/sender). One thread owns it, whatever comes back late belongs to a display or to a wish that may have changed since, and `SendView` is all that the screens of the phone show. `shared/media/sending` has the WebRTC half: one virtual display for each permission to film the screen, H.264 from the encoder of the device, and the sound that the device plays, for which the microphone stays off.

Colours, motion and spacing come from `design/tokens.json`, which a Gradle task turns into `Tokens.kt`. The fonts in `shared/src/main/res/font` are the TrueType files that GitHub publishes at the commit named in [`design/fonts`](../../design/fonts/README.md), because Android reads no WOFF2. `tools/banner.mjs` makes the picture that stands for the app on the home screen of a television.

### The look of the phone

It is made as the home screen of a display is: the living sky fills the screen, the name of the display stands at the top left, and one card stands low on it with everything there is to do. On a tablet, and on a phone on its side, the card is low on the right. What there is to see of a cast (the camera, a photo, a picture from the film) takes the place of the sky. There is one teal button on a card, or a red one that stops something. The words are those of the web sender.

### The sky

It is the sky of every other display: the same two views, the same weathers from the same report, the same hours.

**A finished picture is there at once, on every device.** The build takes the pictures of the [receiver for Linux](../receiver-linux/ui/screens/sky/README.md) into the assets (5 MB). Two to four of them, laid over each other by their share, make the light of one hour, on the minute, and nothing runs in between. The phone's own screens have the five quiet skies of the page that sends.

**Where the device can draw it, the living sky comes out from behind the picture.** That is the engine in [`sky/`](../../sky/README.md) in a WebView under the native words, with the scene that the receiver for Linux has, none of it kept twice. It has to pass, in this order:

| | |
| --- | --- |
| What costs nothing to ask (`Judge.kt`) | Animations are on, no battery is being saved, the device is not hot, it has 3 GB of memory or more, OpenGL ES 3, and a WebView from version 99 on |
| A first look at the graphics card (`assets/sky/sample.js`) | One small shader for a tenth of a second. A card on which a frame would take three times too long is not given the sixty shaders of the sky, which would keep it busy for half a minute |
| The engine's own judge, behind the picture | It finds the step that the card can keep up with 30 times a second and half of the time idle. A device that only manages the plainest step keeps the picture, which is sharper |

A card that was too slow is not asked again until the app or the WebView is another one. On a display, whoever presses a key while the sky is still being tried ends the trial, which begins again later. The living sky ends, and the picture is back, when a cast begins, when something else is on the screen, when the battery is to be saved, when the device gets hot, when memory runs out, when the graphics card is lost, and after 45 seconds in which it had to stand still, for example because this phone shares its screen.

The WebView shows one page out of the assets at an address that does not exist. Whatever else it asks for is not found, and it has no way to the network, to files or to the app but one message port, over which both sides send text (`SkyWindow.kt`, `assets/sky/page.js`).

`adb logcat -s Contrail | grep "the sky"` says what a device shows, and why.

What was measured, on 29 December 2026. No television, phone or tablet was there, so none of it is about their graphics cards:

| | |
| --- | --- |
| The page on a hosted Mac's card, 1920 by 1080 | There after 13 s behind the picture, at the step `good` and later `best`, 30 frames a second. A frame of the display's view takes 2.1 ms at the plainest step, 3.5 at `low`, 6.7 at `good` |
| The living sky in the WebView of Android 16, on an emulator whose processor draws, 480 by 270 | It is drawn, and it moves. The app has about 180 MB in memory instead of 100, and the page's own process 130 to 140 more. That process is gone when a film begins. The app itself keeps about 200 MB when the picture is back after the film. 64 of the 98 more are pages of the WebView's program, which Android takes back when it needs room, and about 25 are in use. After a film without a living sky before it, it has as much as before |
| A WebView of version 66 (Android 9) and 83 (Android 11), on emulators | Neither can read the page. The picture stays |
| A finished picture, on the same emulators, 1920 by 1080 | On the display 0.3 to 0.9 s after the screen came up |

## Test it

```bash
./gradlew :engine:test :sky:test :shared:testDebugUnitTest :tv:testDebugUnitTest :phone:testDebugUnitTest
```

They need the core for this computer, which `core/build-bindings.sh android` has built along the way. `SkyStageTest` goes through all the ways in which the living sky comes and goes. The last two also make a picture of every screen, in `tv/build/pictures` and `phone/build/pictures`, without a device: every weather, both views, phones, tablets, light and dark.

The page of the living sky by itself, in a browser on this computer (`SAMPLE=1` on one with a graphics card says how the first look at a card compares with the sky):

```bash
bun apps/android/e2e/page.ts pictures
```

The conformance suite against the receiver without its screens:

```bash
./gradlew :engine:headless -Pserver=http://localhost:8080
```

It prints a link for `bun spec/conformance/src/main.ts receiver "<link>"`, and lets everyone in by itself.

The phone's way of sending, without the phone and without WebRTC, takes the commands of the desktop app's sender, and with them its tests:

```bash
./gradlew :engine:send && cd ../../e2e && CONTRAIL_SEND=$PWD/../apps/android/engine/build/send bun src/desktop.ts "a link plays"
```

The app itself, on an emulator or a television that `adb` sees. It needs the web sender built, `ffmpeg`, and `bun install` in the root and in `apps/android/e2e`:

```bash
bun apps/android/e2e/run.ts apps/android/tv/build/outputs/apk/debug/tv-universal-debug.apk pictures
```

The phone app the same way. It needs the receiver for Linux as well (`cargo build -p contrail-receiver`), which writes down every picture it decodes:

```bash
bun apps/android/e2e/phone-run.ts apps/android/phone/build/outputs/apk/debug/phone-universal-debug.apk pictures
```

It also makes one network of the emulator and the computer, with `iptables` and through `adb`, for the way that a file takes at home: the display fetches it from the phone. For that it needs `sudo`. With `pipewire`, `wireplumber`, `pipewire-pulse` and `pulseaudio-utils` installed it also listens to what the display plays. For the scanner, the camera of the emulator has to look at `e2e/poster.png`, as [`.github/android-emulator.sh`](../../.github/android-emulator.sh) arranges.

From the phone app on one emulator to the television app on another, through a TURN server (`coturn`):

```bash
PHONE=emulator-5556 TELEVISION=emulator-5554 bun apps/android/e2e/pair-run.ts apps/android/phone/build/outputs/apk/debug/phone-universal-debug.apk apps/android/tv/build/outputs/apk/debug/tv-universal-debug.apk pictures
```

A debug build takes settings from whoever starts it, and writes what is on its display to the log, the link included. A release build does neither. The names are in `tv/src/debug` and `phone/src/debug`. `--es sky living` draws the living sky at its plainest step with whatever there is, also on an emulator, which takes minutes, and `--es sky pictures` never tries.

```bash
adb shell am start -n sh.contrail.tv/.MainActivity --es server 192.168.1.5:8443 --es place Chicago,41.88,-87.63,US --es hour 18.5
```

[`.github/workflows/android.yml`](../../.github/workflows/android.yml) does all of this, on televisions with API 36 and 28 and on plain Android with API 30, which has nothing of Google's, on phones with API 36 and 30, on a tablet, and from a phone to a television. It can be started by hand for a few steps and many times over, for what goes wrong only now and then:

```bash
gh workflow run android.yml -f only="links from" -f times=8
```

With `-f from=<number of a run>` it takes the apps that an earlier run has built, which is quicker while only the tests change.

## The remote

| Key | Home screen | Film | Mirror |
| --- | --- | --- | --- |
| OK | Settings | Pause or play | |
| Left, right | | Ten seconds back or on | |
| Back | Leaves the app | Asks whether to stop | Asks whether to stop |

## What needs a real device

### A phone or a tablet

Nobody has run the app on a real one yet. To check, with a display on the same Wi-Fi:

- **The scanner.** Scan the code from where you sit. It should take less than a second, also in a dark room and at an angle.
- **A mirror.** Share the screen, scroll through something and look at both. `adb logcat -s Contrail | grep sending` says every five seconds which encoder is used, how long it takes and how long the way is. The encoder should not be a `c2.android` one. For the delay, film both screens with another phone at 240 pictures a second, or run `adb shell am start -n sh.contrail.app/sh.contrail.phone.PatternActivity` with a debug build against a receiver that writes its pictures down. Do it with another app in front, as everybody uses it: from Android 14 on nothing keeps the Wi-Fi from saving power then, which can add to the delay.
- **A mirror from Android 15.** The emulator of that version gives broken pictures of itself, so only Android 11 and 16 have been measured, and most phones have 15 now.
- **A file at home.** Send a long video from the gallery to a display on the same Wi-Fi. It starts within two seconds, and `adb logcat -s Contrail` does not say that the display cannot fetch the file. Then swipe the app out of the recent ones and jump about in the film from another device, or from the display. The film goes on. On the emulators `adb` stands in for the Wi-Fi.
- **Another network.** Share the screen with another app in front, wait a minute, and switch the Wi-Fi off so that the phone goes on over mobile data. The picture stands still for less than fifteen seconds. The same when the Wi-Fi comes back, and from one access point to another. It needs a server that both networks reach.
- **One app and not the whole screen**, on Android 14 and later: choose it in the question of the system, and turn the phone.
- **Sound.** Switch on **Send the sound too** and play a video in a browser. Lips and voice agree, the phone itself can be silent, and the green light of the microphone stays off. Netflix and calls stay silent.
- **The lock.** Lock the phone during a mirror. From Android 15 on the system ends it, and both sides say so.
- **Turning, an incoming call, and an hour of sharing.** The phone gets warm but not hot.
- **Photos.** On Android 9 to 12, pick a photo and a file with the buttons of the app: the list there is the system's, and only that of Android 16 has been tried. Send one that the camera of the phone made (HEIC on many), and a long 4K video, then jump about in it.
- **Volume keys** change the display while it plays a film.
- **The back of a tablet.** Use it as a display for a day: it stays cool, and touching it answers a question.
- **The sky.** `adb logcat -s Contrail | grep "the sky"` says "living" on most phones of the last five years, some ten seconds after the app was opened, with the step and the milliseconds of each frame. The clouds drift, the card and the list scroll as before, and half an hour with the app open does not cost more than a few per cent of the battery. With the battery saver on, the clouds stand still.

### A television

Nobody has run this on a television yet. To check, with the app installed and a cast from a laptop on the same network:

- **Mirrors.** Share a moving screen for ten minutes. The picture keeps up with the hand, and `adb logcat -s Contrail` says which decoder is used. Then with sound: lips and voice agree.
- **What it says it can decode.** `adb logcat -s Contrail | grep decodes` lists it at the start. A cheap stick that lists AV1 and stutters should not list it: tell us its name.
- **The first start.** Right after installing, press OK as soon as the home screen is there. The settings open at once.
- **The sky.** `adb logcat -s Contrail | grep "the sky"` says after some seconds what it shows. On a stick that is "finished pictures, because it has 1900 MB of memory" or the like, and the clouds stand still. With 3 GB or more it looks at the graphics card first: a line has the card's name and about how long a frame will take. Then either "finished pictures again, slow", or, after up to a minute and a half, "living, step good, 9 ms". Tell us these lines and the name of the television.
- **The living sky, where there is one** (an Nvidia Shield, most tablets). While it is being tried, open the settings and go up and down in them: the remote is answered at once. The clouds drift without a stutter for ten minutes. Cast a film: it starts as quickly as with `--es sky pictures`, and `adb shell ps -A | grep webview` shows no process of ours any more. After the film the home screen is there at once, and the clouds move again within a minute. After an evening the television is warm at most.
- **A WebView that is switched off or old.** `adb shell cmd webviewupdate set-webview-implementation` or the settings of the system can take it away: the pictures stay.
- **Sleep.** Let the television sleep, wake it, and cast again within five seconds.
- **The plug.** Pull it during a cast, ten times. The app starts each time, with the same name and the devices it knew.
- **Fire TV.** The same on Fire OS 7, 8, 14 and 16. Text fields open its own keyboard.
- **Nearby.** `avahi-browse -r _contrail._tcp` on a computer in the same network shows the display.
- **Protected and HDR films, 4K and frame rates** other than 60.

## Licences

The apps are under Apache-2.0. `tools/licences.sh` writes the notices of everything in them into `shared/src/main/res/raw/licences.txt`, which they show under **About Contrail**. Run it after a change of a dependency.
