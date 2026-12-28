# Other casting systems

Google Cast devices, and later AirPlay ones, in the same list and behind the same buttons as Contrail displays. Each system is a [`Backend`](../core/contrail-core/src/backend.rs) of the core. Contrail's protocol knows nothing of them.

| Folder | What it is |
| --- | --- |
| [`cast/`](cast) | `contrail-interop-cast`: sends to Google Cast devices |
| [`serve/`](serve) | `contrail-interop-serve`: serves a file from this computer to a display that plays links |
| [`send/`](send) | `contrail-send`: a small program that lists every display and plays links and files on them |
| [`standin/`](standin) | A pretend Cast device, for tests |

| | State |
| --- | --- |
| Finding Cast devices, playing links on them, and their status | Works against the stand-in. No real device has been tried yet |
| Mirroring to Cast devices, from encoded frames | Works with the reference receiver of [Open Screen](https://chromium.googlesource.com/openscreen), in H.264 and VP8 with sound. No real device has been tried yet |
| Sending to AirPlay devices, receiving AirPlay | Not started: [`prompts/interop.md`](../prompts/interop.md) |

## From the command line

```bash
cargo install --path interop/send
```

```bash
contrail-send                                        # the displays on this network
contrail-send play holiday.mp4 --on "Living room"
contrail-send play https://example.org/film.mp4 --on kitchen
```

It asks for the code on a Contrail display once. While something is on, type `pause`, `play`, `seek 1:30`, `volume 40`, `stop` or `leave` and press Enter. `contrail-send --help` has the rest.

## In an app

```toml
[features]
google-cast = ["dep:contrail-interop-cast"]

[dependencies]
contrail-core = { workspace = true, features = ["mdns", "net"] }
contrail-interop-cast = { path = "../../interop/cast", optional = true }
```

```rust
let (backend, contrail_io) = backend::contrail(identity, profile, pairings);
let mut hub = Hub::new();
hub.add(backend);

let (backend, cast_io) = contrail_interop_cast::google_cast();   // on a tokio runtime
hub.add(backend);
cast_io.look()?;                                                 // fails where the network does not allow it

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
- `needs_code` is false: a Cast device takes everybody on its network. Some televisions ask the person in front of them, and that is `ConnectionState::WaitingForApproval { number: false }`.
- `Playback::position` was right when the event came. While the state is `Playing`, add the time since.
- An app with a loop of its own can leave `run_hub` and drive the hub itself. It then needs `Hub::wake_with`, because Cast devices have news without being asked.
- **Files** go over HTTP, as in section 13 of the protocol, to Contrail displays and Cast devices alike:

  ```rust
  let offer = FileServer::start().await?.offer("holiday.mp4")?;          // served until this is dropped
  let display = hub.with(move |hub, _| hub.direct_address(&connection)).await;
  let cast = Cast::Url { url: offer.url(display)?, mime: Some(offer.mime().into()), .. };
  ```

  Without a `direct_address` the display is on another network, and a file has to take the data channel.

## Google Cast

### What works, and what cannot

A film from a link behaves as it does on a Contrail display: `Connecting`, `Loading`, `Playing`, a title and a picture, pausing, seeking, volume, and `Ended` for three seconds before the home screen comes back. What is on when the app connects is shown too, whoever started it, and can be paused and stopped. Replacing it is asked about first. If the connection breaks, the link comes back to the same film for up to a minute.

- **Who is casting** is not known. Cast devices only say which app is on, so `Busy { by }` holds the name of an app, or nothing.
- **What plays is up to the device.** There is no conversion here. Every Cast device plays MP4 with H.264 and AAC. Sources of HLS and DASH streams have to allow other sites to read them (CORS).
- **Protected films do not play.** A stream with DRM fails with `ErrorCode::Drm`, where the device says so.
- **A television may keep its volume to itself.** Then `Volume` is refused with `NotSupported`.
- **A Contrail receiver cannot appear as a Cast device.** Only devices that Google has certified can.

### Whom you are talking to

A device's certificate is made by itself. A real one also signs it with a key from its factory, and Google's own senders check that. This one does not. So nobody else on the network can read along, but someone on the same network could pretend to be the television, and would then get the links and titles that are sent to it, and could show or withhold what they like. A Contrail display proves who it is, and a Cast device does not.

A sender needs no permission from a Cast device either: everybody on the network can take it over.

### Where this comes from

Google's [additional terms](https://developers.google.com/cast/docs/terms) are for people who use the Cast SDK, and forbid building an equivalent with it. Nothing here uses the SDK or needs its registration. An app that contains the SDK as well would be bound by them, so do not put both into one app.

| What | Source | Licence |
| --- | --- | --- |
| Messages, discovery, starting and stopping an app | [Open Screen](https://chromium.googlesource.com/openscreen), `cast/common/channel/proto`, `cast/common/public/receiver_info.cc`, `cast/protocol` and `cast/docs` | BSD 3-Clause |
| Playing, pausing and seeking, the status of a player | [Chromium](https://chromium.googlesource.com/chromium/src), `components/media_router/common/providers/cast/channel` and `chrome/browser/media/router/providers/cast` | BSD 3-Clause |
| The numbers of the player's errors and abilities | [pychromecast](https://github.com/home-assistant-libs/pychromecast), `controllers/media.py` | MIT |

They were read for how the protocol works. No code was copied. The crates in use are Apache-2.0, MIT, ISC or BSD licensed, and `core/notices.sh <package> <target>` lists them.

## Tests

```bash
cargo test -p contrail-interop-cast -p contrail-interop-serve -p contrail-send
```

The stand-in speaks the protocol with code of its own, fetches what it is told to play and reads its length. It does not decode anything.

With a real display for Linux beside it, `contrail-send` lists both and plays the same film on both, with the same words typed:

```bash
cargo build -p contrail-receiver
CONTRAIL_RECEIVER=$PWD/target/debug/contrail-receiver cargo test -p contrail-send --test both
```

To try an app by hand:

```bash
cargo run -p contrail-cast-standin -- "Pretend TV"
```
