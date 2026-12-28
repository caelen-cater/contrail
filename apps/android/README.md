# Contrail for Android

| App | State |
| --- | --- |
| `:tv`, for Google TV, Android TV and Fire TV | Receives screens, links, files and photos. Tested on emulators, not yet on a real television |
| Phone and tablet | To be built. What it needs of the protocol is in `:engine` already |

One television app serves all of them, because nothing in it needs Google Play services. New Fire TV Sticks run Vega OS, which cannot run Android apps at all, so there will be none for them.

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

Then the app:

```bash
cd apps/android && ./gradlew :tv:assembleDebug
```

```bash
adb install -r tv/build/outputs/apk/debug/tv-universal-debug.apk
```

It uses `contrail.sh`. For a server of your own, press OK on the home screen and choose **Server**. An address on your own network, such as `192.168.1.5:8443`, may have a certificate that it made itself.

`./gradlew :tv:assembleRelease` gives one file for each processor, of 13 to 24 MB. They have no signature until there is a key for one:

```bash
keytool -genkeypair -keystore contrail.jks -alias contrail -keyalg RSA -keysize 4096 -validity 10000
```

```bash
CONTRAIL_KEYSTORE=$PWD/contrail.jks CONTRAIL_KEYSTORE_PASSWORD=... ./gradlew :tv:assembleRelease
```

Keep that file and its password safe, and out of the repository. An app can only be updated with the key it was first published with.

## Where things are

| Folder | What is in it |
| --- | --- |
| `core` | The Kotlin half of the bindings, which `core/build-bindings.sh` writes. Nothing is kept here |
| `engine` | A whole receiver without its pixels, and a sender's connection: `ReceiverHost`, `SenderConnection`. Also the sockets, the server for devices nearby, the settings, the weather and who is on the display when. Plain Kotlin, so all of it runs and is tested on a computer |
| `sky` | The living sky, in OpenGL ES 2. It is the one of the [receiver for Linux](../receiver-linux/ui/screens/sky/README.md): `tools/sky.mjs` takes the shaders from there, and a test compares the numbers. Plain Kotlin as well |
| `shared` | What needs Android: keys, the network, Media3, WebRTC, the type and the colours, and the screens of a display |
| `tv` | The television app: the remote and the settings |
| `e2e` | The app on an emulator, with a real server, real browsers and its remote |

`ReceiverHost` has the shape of `app.rs` in the receiver for Linux. One thread owns the engine. It tells the player what to do, `Director` decides when the display changes hands, and `View` is what the screens show. The screens go from home to a cast through black, and the video is put in place only while they say that they are black.

Colours, motion and spacing come from `design/tokens.json`, which a Gradle task turns into `Tokens.kt`. The fonts in `shared/src/main/res/font` are the TrueType files that GitHub publishes at the commit named in [`design/fonts`](../../design/fonts/README.md), because Android reads no WOFF2.

### The sky on a television

A new sky is painted every one to eight seconds, a few rows between two frames, and the display fades from each to the next. The aircraft and their trails are drawn at up to 30 frames a second. The scene measures how long both take, and draws fewer frames and coarser skies on a slow television. Where the processor has to draw, as on an emulator, it makes one still picture for every minute of the clock.

## Test it

```bash
./gradlew :engine:test :sky:test :tv:testDebugUnitTest
```

The last one also makes a picture of every screen, in `tv/build/pictures`, without a television. `./gradlew :sky:paint` (with Mesa installed) paints the skies behind them first, in `sky/build/pictures`.

The conformance suite against the receiver without its screens:

```bash
./gradlew :engine:headless -Pserver=http://localhost:8080
```

It prints a link for `bun spec/conformance/src/main.ts receiver "<link>"`, and lets everyone in by itself.

The app itself, on an emulator or a television that `adb` sees. It needs the web sender built, `ffmpeg`, and `bun install` in the root and in `apps/android/e2e`:

```bash
bun apps/android/e2e/run.ts apps/android/tv/build/outputs/apk/debug/tv-universal-debug.apk pictures
```

A debug build takes settings from whoever starts it, and writes what is on its display to the log, the link included. A release build does neither. The names are in `tv/src/debug`.

```bash
adb shell am start -n sh.contrail.tv/.MainActivity --es server 192.168.1.5:8443 --es place Chicago,41.88,-87.63,US --es hour 18.5
```

[`.github/workflows/android.yml`](../../.github/workflows/android.yml) does all of this, on Android TV with API 36 and 28 and on plain Android with API 30, which has nothing of Google's. It can be started by hand for a few steps and many times over, for what goes wrong only now and then:

```bash
gh workflow run android.yml -f only="links from" -f times=8
```

## The remote

| Key | Home screen | Film | Mirror |
| --- | --- | --- | --- |
| OK | Settings | Pause or play | |
| Left, right | | Ten seconds back or on | |
| Back | Leaves the app | Asks whether to stop | Asks whether to stop |

## What needs a real device

Nobody has run this on a television yet. To check, with the app installed and a cast from a laptop on the same network:

- **Mirrors.** Share a moving screen for ten minutes. The picture keeps up with the hand, and `adb logcat -s Contrail` says which decoder is used. Then with sound: lips and voice agree.
- **What it says it can decode.** `adb logcat -s Contrail | grep decodes` lists it at the start. A cheap stick that lists AV1 and stutters should not list it: tell us its name.
- **The first start.** Right after installing, press OK as soon as the home screen is there. The settings open at once. If the display stands still for seconds first, its driver holds up everything while it builds the shader of the sky, as one of the emulator's renderers does for ten seconds. `adb logcat -s Contrail | grep "the sky"` shows it as a long time for "first drawn with": tell us that line and the name of the television.
- **The sky.** It moves without a stutter, and the stick stays cool after an hour on the home screen.
- **Sleep.** Let the television sleep, wake it, and cast again within five seconds.
- **Fire TV.** The same on Fire OS 7, 8, 14 and 16. Text fields open its own keyboard.
- **Nearby.** `avahi-browse -r _contrail._tcp` on a computer in the same network shows the display.
- **Protected and HDR films, 4K and frame rates** other than 60.

## Licences

The app is under Apache-2.0. `tools/licences.sh` writes the notices of everything in it into `shared/src/main/res/raw/licences.txt`, which the app shows under **About Contrail**. Run it after a change of a dependency.
