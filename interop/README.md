# Other casting systems

Google Cast and AirPlay devices, for `contrail-send`, which has them in one list with Contrail displays and plays on all of them with the same words. No other app uses them yet, and [any can](#in-an-app). Each system is a [`Backend`](../core/contrail-core/src/backend.rs) of the core. Contrail's protocol knows nothing of them.

| Folder | What it is |
| --- | --- |
| [`cast/`](cast) | `contrail-interop-cast`: sends to Google Cast devices |
| [`airplay/`](airplay) | `contrail-interop-airplay`: sends to AirPlay devices |
| [`serve/`](serve) | `contrail-interop-serve`: serves a file from this computer to a display that plays links |
| [`send/`](send) | `contrail-send`: a small program that lists every display and plays links and files on them |
| [`standin/`](standin), [`airplay-standin/`](airplay-standin) | A pretend Cast device and a pretend AirPlay device, for tests |
| [`uxplay-standin/`](uxplay-standin) | A pretend UxPlay, for the tests of the Linux display |

The other way round, casting from Apple's devices to a Contrail display, is in the [Linux receiver](../apps/receiver-linux), and [explained below](#from-apples-devices-to-a-contrail-display). A Contrail display cannot appear as a Chromecast: Google lets only devices that it has certified do that.

| | State |
| --- | --- |
| Links and files on Google Cast devices | Work against a stand-in of our own. No real device has been tried yet |
| A live screen on Google Cast devices | Works with the reference receiver of [Open Screen](https://chromium.googlesource.com/openscreen), in H.264 and VP8 with sound. No real device has been tried yet |
| Links and files on AirPlay devices | Work against a stand-in of our own, which is all that they were tried with. No real device has been tried yet |
| A live screen on AirPlay devices | Works against the same stand-in, with the crate [`tvpipe`](https://github.com/mitsuhiko/tvpipe), whose author has shown one on an Apple TV and an LG television. Not on devices that insist on FairPlay, see below |
| The screen of an iPhone, iPad or Mac on a Contrail display for Linux | Works with UxPlay 1.68 as Ubuntu 24.04 has it, installed by the owner, and with `tvpipe` in place of a phone. No real iPhone has been tried yet. Off until the owner switches it on |

If you have a Google Cast or AirPlay device, [`DEVICES.md`](DEVICES.md) says how to try it in two minutes.

## From the command line

```bash
cargo install --path interop/send
```

```bash
contrail-send                                        # the displays on this network
contrail-send play holiday.mp4 --on "Living room"
contrail-send play https://example.org/film.mp4 --on kitchen
contrail-send check --on "Living room"               # tries everything, and says how it went
```

It asks for the code on a Contrail display or an Apple TV once. While something is on, type `pause`, `play`, `seek 1:30`, `volume 40`, `stop` or `leave` and press Enter. `contrail-send --help` has the rest.

The display fetches a file from this computer, so a firewall on this computer must let it in. `contrail-send` says so when a display never came, and [`DEVICES.md`](DEVICES.md#a-firewall-on-this-computer) says how.

## In an app

```toml
[features]
google-cast = ["dep:contrail-interop-cast"]
airplay = ["dep:contrail-interop-airplay"]

[dependencies]
contrail-core = { workspace = true, features = ["mdns", "net"] }
contrail-interop-airplay = { path = "../../interop/airplay", features = ["mirror"], optional = true }
contrail-interop-cast = { path = "../../interop/cast", features = ["mirror"], optional = true }
```

Without `mirror` they only play links and files, and need less to build.

```rust
let (backend, contrail_io) = backend::contrail(identity, profile, pairings);
let mut hub = Hub::new();
hub.add(backend);

let (backend, cast_io) = contrail_interop_cast::google_cast();   // on a tokio runtime
hub.add(backend);
cast_io.look()?;                                                 // fails where the network does not allow it

let (backend, airplay_io, mut changes) = contrail_interop_airplay::airplay(this_computer, pairings);
hub.add(backend);
airplay_io.look()?;

let (hub, mut updates) = net.run_hub(hub, contrail_io.clone());
```

That is all there is to it. From there on nothing says which system a device speaks, apart from `device.key.system`:

```rust
let devices = hub.with(|hub, _| hub.devices()).await;
let connection = hub.with(move |hub, now| hub.connect(now, &device.key, code)).await;
hub.with(move |hub, now| hub.command(now, &connection, Command::Pause)).await;

while let Some(update) = updates.recv().await {
    match update {
        HubUpdate::Save(pairing) => ..,                          // Contrail displays only
        HubUpdate::Forget(receiver) => ..,
        HubUpdate::Event(BackendEvent::Devices) => ..,           // ask for the list again
        HubUpdate::Event(BackendEvent::Connection(connection, state)) => ..,
        HubUpdate::Event(BackendEvent::Playback(connection, playback)) => ..,
        HubUpdate::Event(BackendEvent::Refused(connection, error)) => ..,
        ..
    }
}
```

- `cast_io.add(name, address)` adds a device by its address, for networks that keep devices from finding each other.
- **Who has to be asked for what.** A Cast device takes everybody on its network. Some televisions ask the person in front of them, and that is `ConnectionState::WaitingForApproval { number: false }`. An AirPlay device that shows a code says `WaitingForApproval { number: true }` when it is on the screen, as a Contrail display does, and the answer is `Command::ApprovalNumber`. One with a password has `needs_code`, and wants it in `connect`.
- **AirPlay codes are typed once.** Every `Change::Save(pairing)` in `changes` has to be kept (`Pairing::to_bytes`) where only this person can read it, and handed to `airplay` at the next start.
- **A known AirPlay device that cannot prove who it is has to show a code**, whatever it says about itself: `WaitingForApproval { number: true }` once more. `airplay_io.knows(&device.key)` tells this from the first time, and the app should say it, because the device may be another one. Nothing is lost when nobody types anything. One that has no code to show ends with `BackendError::Other(CHANGED)`. Only the person can say that a device was replaced, and then `airplay_io.forget(&device.key)` lets it in as a new one. `Change::Forget` is for the app's storage.
- **A firewall on this computer** keeps devices from fetching files, and AirPlay devices from asking for the time, without which they play nothing. `Offer::was_asked_for` and `BackendError::Other(SHUT_OUT)` tell this from a film that does not play.
- **A film on an AirPlay device ends when its app leaves.** On all others it plays on. `contrail-send` says so before it happens.
- `Playback::position` was right when the event came. While the state is `Playing`, add the time since.
- An app with a loop of its own can leave `run_hub` and drive the hub itself. It then needs `Hub::wake_with`, because Cast devices have news without being asked.
- **Files** go over HTTP, as in section 13 of the protocol, to Contrail displays and Cast devices alike:

  ```rust
  let offer = FileServer::start().await?.offer("holiday.mp4")?;          // served until this is dropped
  let display = hub.with(move |hub, _| hub.direct_address(&connection)).await;
  let cast = Cast::Url { url: offer.url(display)?, mime: Some(offer.mime().into()), .. };
  ```

  A connection to a display that was met before may be older than the news that it is on this network. It then has no `direct_address`, and a second connection has one. Without that the display is on another network, and a file has to take the data channel.

### A live screen

This is where the systems differ. A Contrail display takes WebRTC, and a Cast device takes frames that are already encoded, over a protocol of its own. So on a connection whose `system` is `contrail_interop_cast::SYSTEM` the app does not make an offer with `Command::RtcOffer`, which is refused with `NotSupported`, but hands over its frames:

```rust
let what = MirrorOffer { video: vec![Codec::H264], width: 1920, height: 1080, ..MirrorOffer::default() };
let (frames, mut events) = cast_io.mirror(&connection, what)?;
hub.with(move |hub, now| hub.command(now, &connection, Command::Cast { cast: Cast::Mirror { title }, replace })).await;

while let Some(event) = events.recv().await {                     // None when it is over
    match event {
        MirrorEvent::Ready(limits) => ..,                         // the encoder has to keep to these
        MirrorEvent::KeyFrame => ..,                              // the next picture has to stand by itself
        MirrorEvent::Bitrate(bits_a_second) => ..,                // what the network takes
    }
}

frames.picture(Frame { data, is_key, time });                     // from any thread, and `sound` for Opus
```

Dropping the last clone of `frames` ends it, and so does `Command::Stop`. `Playback` is `Connecting` until the device has agreed, then `Playing`.

| | What the encoder has to make |
| --- | --- |
| Picture | H.264 in constrained baseline, or VP8. No B-frames. One whole access unit in each `Frame`, H.264 with start codes and with SPS and PPS in front of every key frame |
| Sound | Opus, 48 kHz, stereo, one packet in each `Frame` |
| `time` | When it was recorded, on one clock for both |

In GStreamer that is `h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au ! appsink` behind the encoder, and `opusenc ! appsink` for the sound:

```rust
let sample = sink.pull_sample()?;
let (buffer, segment) = (sample.buffer()?, sample.segment()?.downcast_ref::<gst::ClockTime>()?);
let frame = Frame {
    data: buffer.map_readable()?.to_vec(),
    is_key: !buffer.flags().contains(gst::BufferFlags::DELTA_UNIT),
    time: segment.to_running_time(buffer.pts()?)?.into(),        // not the PTS: encoders shift that
};
```

`MirrorEvent::KeyFrame` becomes a `gst_video::UpstreamForceKeyUnitEvent` on the encoder's source pad. The encoder may run before `Ready`, and what it makes until then is thrown away.

The device shows a picture 200 ms after it was taken, because that is the delay that is asked for (`MirrorOffer::delay`), and Chromium's. Less leaves less time to send again what the Wi-Fi has lost.

With AirPlay the calls are the same (`airplay_io.mirror(&connection, what)?`, then `Cast::Mirror`), and the frames are nearly so:

- H.264 only, of the size that the offer names. The device fits it to its screen, so there are no limits to keep to, and `MirrorEvent::Ready` has none in it.
- **Sound is not encoded.** `frames.sound(samples, time)` takes 44,100 samples of 16 bits a second for each side, left and right in turn. Another rate has to be converted first.
- There is no news about the network. If it is too slow, pictures are left out until the next key frame, and `MirrorEvent::KeyFrame` asks for one.

## Google Cast

### What works, and what cannot

**Links and files.** A film from a link behaves as it does on a Contrail display: `Connecting`, `Loading`, `Playing`, a title and a picture, pausing, seeking, volume, and `Ended` for three seconds before the home screen comes back. What is on when the app connects is shown too, whoever started it, and can be paused and stopped. Replacing it is asked about first. If the connection breaks, the link comes back to the same film for up to a minute.

- **Who is casting** is not known. Cast devices only say which app is on, so `Busy { by }` holds the name of an app, or nothing.
- **What plays is up to the device.** There is no conversion here. Every Cast device plays MP4 with H.264 and AAC. Sources of HLS and DASH streams have to allow other sites to read them (CORS).
- **A live screen** ends when the connection breaks, and on devices without a picture there is none.
- **Protected films do not play.** A stream with DRM fails with `ErrorCode::Drm`, where the device says so.
- **A television may keep its volume to itself.** Then `Volume` is refused with `NotSupported`.
- **A Contrail receiver cannot appear as a Cast device.** Only devices that Google has certified can.

### Whom you are talking to

A device's certificate is made by itself. A real one also signs it with a key from its factory, and Google's own senders check that. This one does not. So nobody else on the network can read along, but someone on the same network could pretend to be the television, and would then get the links and titles that are sent to it, and could show or withhold what they like. A Contrail display proves who it is, and a Cast device does not.

A sender needs no permission from a Cast device either: everybody on the network can take it over.

A live screen is encrypted with AES-128 under keys that go through that connection, new ones each time. So the same holds: nobody else can watch, unless they were taken for the television.

### Where this comes from

Google's [additional terms](https://developers.google.com/cast/docs/terms) are for people who use the Cast SDK, and forbid building an equivalent with it. Nothing here uses the SDK or needs its registration. An app that contains the SDK as well would be bound by them, so do not put both into one app.

| What | Source | Licence |
| --- | --- | --- |
| Messages, discovery, starting and stopping an app | [Open Screen](https://chromium.googlesource.com/openscreen), `cast/common/channel/proto`, `cast/common/public/receiver_info.cc`, `cast/protocol` and `cast/docs` | BSD 3-Clause |
| Live screens: what is offered, the packets, and what is sent again | Open Screen, `cast/protocol/streaming_session_protocol.md` and `cast/streaming` | BSD 3-Clause |
| Playing, pausing and seeking, the status of a player | [Chromium](https://chromium.googlesource.com/chromium/src), `components/media_router/common/providers/cast/channel` and `chrome/browser/media/router/providers/cast` | BSD 3-Clause |
| The numbers of the player's errors and abilities | [pychromecast](https://github.com/home-assistant-libs/pychromecast), `controllers/media.py` | MIT |

They were read for how the protocol works. No code was copied. The clips in `send/assets` are our own. The crates in use are Apache-2.0, MIT, ISC or BSD licensed, and `core/notices.sh <package> <target>` lists them.

## AirPlay

### What works, and what cannot

**Links and files** behave as on a Contrail display: `Loading`, `Playing`, a title, pausing, seeking, volume, and `Ended` for three seconds before the home screen comes back.

- **Films go into the device's queue.** Apple TVs have been told what to play with `POST /play` since the first one, and that is what most descriptions of AirPlay have. Since tvOS 18 they answer it with yes and play nothing, and televisions of other makers never knew it. They all take commands on a stream of their own (`insertPlayQueueItem`, `setRate`, `seek`, `playbackInfo`), so that is what is tried first. `/play` is left for older ones.
- **The device needs this computer.** AirPlay has it so: when the sender goes, the film ends.
- **Who else is casting** is not known, only that somebody is (`Busy { by: None }`). When somebody else takes over, the film is over here.
- **What plays is up to the device.** There is no conversion here. MP4 with H.264 and AAC nearly always plays. Apple TVs fetch films in pieces, so a server has to know `Range`. Ours does.
- **Volume** is refused with `NotSupported` where the device does not give it away. An Apple TV may leave it to the television.
- **Protected films do not play.** The device's player says so, and it becomes `ErrorCode::Drm`.
- **Speakers are not in the list.** They take sound as a stream, and a link means nothing to them.
- **A device that announces its name and address and nothing else** is asked what it is. Otherwise it would never be in the list, because nobody asks for its record a second time.

**How devices let others in**

| The device | What happens |
| --- | --- |
| shows a code, as Apple TVs do | It is typed once. Both ends keep each other's keys and prove who they are from then on. If the device cannot, it has to show a code again, even if it now says that it takes everybody |
| takes everybody, as many televisions do | Nothing is asked. The connection is encrypted, and nothing proves who is at its other end |
| says that it takes everybody and then does not | It shows a code |
| has a password | It takes the place of the code, once. A Mac or an Apple TV may ask for it again in another way (HTTP Digest), and that is not built |
| takes only its Apple Home, or its owner | It cannot be used from here. The owner can let in everybody on the network, in the Home app |
| is an Apple TV of the third generation or older | It is tried without a code. Its own way of pairing is not built |

### Can other systems show their screen?

**Yes, on every device that pairs in the way of HomeKit and does not insist on FairPlay.** Until 2026 the usual answer was no, because Apple's senders wrap the key of a live screen in FairPlay, and all free implementations of that go back to code of unclear origin under the GPL or LGPL. They must not come near an Apache-2.0 project.

But a device that has paired in the way of HomeKit shares a secret with the sender already, and takes a live screen under keys made from that. `tvpipe` (Apache-2.0) has found this out. Its own FairPlay part is LGPL, in a crate of its own that is switched off unless it is asked for, and it is off here. A step in CI fails if it ever gets in.

| Devices | A live screen |
| --- | --- |
| Apple TV 4K and HD, after a code | Works, says the author of `tvpipe`, who has seen it on an Apple TV 4K with tvOS 26.6 |
| Televisions from LG | Work, says the same author, for an OLED C5 and by a report for another |
| Televisions from Samsung | Work, by a report for The Frame |
| Roku | Probably not. It is said to want FairPlay |
| Apple TV of the third generation and older | No. They want FairPlay |

None of these were tried by us. A device that insists on FairPlay is refused with `NotSupported`. If Apple makes it a condition everywhere one day, this ends, and there is no way around it within our licence.

A FairPlay module by somebody else, run as a separate program, would be possible as well. It is not done: it would have to come from the same code, and only old devices need it.

### Where this comes from

Apple has published nothing about AirPlay. These were read for how it works, and no code was copied:

| What | Source | Licence |
| --- | --- | --- |
| Pairing, encryption, the session, `/play` | [pyatv](https://github.com/postlund/pyatv), and its pull request [2846](https://github.com/postlund/pyatv/pull/2846) for newer Apple TVs | MIT |
| The queue and its commands | [dart_cast](https://github.com/abdelaziz-mahdy/dart_cast), [Olo](https://github.com/benmyles/olo), [Plays](https://github.com/velocityzen/Plays) | MIT |
| Features and flags, passwords, who is let in, live screens | [tvpipe](https://github.com/mitsuhiko/tvpipe), `docs/airplay-mirroring.md` | Apache-2.0 |

`tvpipe` itself is in every program that is built with `mirror`. The known answers in `airplay/src/vectors.txt` are from its tests. The rest of the crates in use are Apache-2.0, MIT, ISC, BSD or Unicode licensed.

Projects under the GPL and AGPL that do some of this were not opened.

### From Apple's devices to a Contrail display

Nobody has written the receiving end of AirPlay's video under a licence that we could use. [UxPlay](https://github.com/FDH2/UxPlay) does it well and is under the GPL, version 3, and it says itself that the standing of the FairPlay library in it is unclear. So nothing of it is in Contrail: it is not linked, not bundled, not downloaded, and nobody here has opened its source. What the display for Linux can do is start it as a program of its own, if the owner has installed it and switched it on.

```bash
sudo apt install uxplay                        # Debian, Ubuntu and Raspberry Pi OS. 1.68 or later
contrail-receiver set airplay.enabled on       # or on the settings page
contrail-receiver status                       # says whether it is in the list, and the code
```

- The display is then in the AirPlay list of devices on the same network, under its own name, whenever nothing else is being cast.
- Mirroring is a cast like any other. It fades in and out, apps see it in the status under the name "AirPlay", can end it, and are asked before they replace it. When it is over, the home screen comes back. While somebody else casts, UxPlay does not run, so a phone cannot break in.
- UxPlay's own sound goes to the speakers directly, so the volume is that of the phone. Music without a picture plays while the home screen stays.
- New devices are asked for a code of four digits, which is on the settings page. That is UxPlay's `-pin`: `pyatv` in place of a phone was refused with a wrong code and let in with the right one. It keeps guests out and nothing more, because UxPlay leaves it to the device to ask. `tvpipe` never does, and was let in without a code. With `airplay.code` set to `""`, nobody is asked.
- Films from Netflix and other protected video do not come through.
- If UxPlay ends by itself, the log says only that, and the settings page has its last words. From the moment when a phone connects they are not kept, because they name it.
- `airplay.arguments` in the settings file takes more of UxPlay's options, such as `["-p", "7000"]` for fixed ports behind a firewall. Only the file can name another program: neither the settings page nor the local API can.

It needs GStreamer 1.24 or later on the display, because the pictures go from one program to the other through GStreamer's `unixfdsink` and `unixfdsrc`. That leaves out Debian 12. It also needs Avahi, without which UxPlay does not start.

The Flatpak of the desktop app does not have it, because a program in there cannot start one outside. Any other build for an app store has to leave it out: `cargo build -p contrail-receiver --no-default-features --features desktop`.

Some of the test casts from `tvpipe`, on some runs every second one, never showed a picture, and the home screen simply stayed. UxPlay had lost the beginning of the stream. That happens as often to UxPlay alone, without Contrail, and hardly ever when `tvpipe` is told to send with more delay, so it lies between those two. Whether a phone ever meets it is not known.

## Tests

```bash
cargo test -p contrail-interop-airplay -p contrail-interop-cast -p contrail-interop-serve -p contrail-send
```

These run on Linux and Windows in one workflow, and on macOS in another, on whichever Mac GitHub has. Finding devices with mDNS is only tested on Linux.

The stand-ins speak the protocols with code of their own, fetch what they are told to play and read its length. They do not decode anything.

The one for AirPlay has been written by the same people as the sender, from the same descriptions. What speaks for it beyond that: the pairing gives the known answers of an implementation in Python, the description of itself that a real Apple TV has sent is read, and `tvpipe`, which has nothing in common with our sender, pairs with it and shows it a live screen.

With a real display for Linux beside it, `contrail-send` lists both and plays the same film on both, with the same words typed:

```bash
cargo build -p contrail-receiver
CONTRAIL_RECEIVER=$PWD/target/debug/contrail-receiver cargo test -p contrail-send --test both
```

The same display with a pretend UxPlay: what reaches the screen, what the settings page is told, and another device that wants the display:

```bash
CONTRAIL_RECEIVER=$PWD/target/debug/contrail-receiver cargo test -p contrail-uxplay-standin
```

Open Screen has a small Cast device for trying senders with. It takes live screens and has no player for links. The test looks at the pictures that it shows. Building it fetches 3 GB and takes up to an hour:

```bash
interop/reference/build.sh ~/cast
CAST_RECEIVER=~/cast/cast_receiver cargo test -p contrail-send --test reference
```

To try an app by hand:

```bash
cargo run -p contrail-cast-standin -- "Pretend TV"
cargo run -p contrail-airplay-standin -- "Pretend Apple TV" 0417      # with its code
```
