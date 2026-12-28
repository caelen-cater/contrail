# Contrail core

The protocol, once, in Rust. Everything that has to be right on every platform lives here: identity, encryption, pairing, the relay client, channels, sessions and discovery. Apps add screens, video and sockets.

| Crate | What it is |
| --- | --- |
| `contrail-core` | The protocol. No I/O unless a feature asks for it |
| `contrail-wasm` | JavaScript bindings (wasm-bindgen) |
| `contrail-ffi` | Swift and Kotlin bindings (UniFFI) |
| `contrail-testkit` | The program the conformance suite drives, and a network in memory for tests |

`contrail-core` features: `net` (tokio WebSocket and HTTP drivers, LAN listener), `mdns` (discovery and advertising). Neither builds for WASM. The default is none.

## How it is put together

The two engines, `SenderLink` and `Receiver`, are state machines without I/O, clocks or threads. The caller tells them what happened and what time it is, and asks what to do next:

```
             bytes in, clock, commands
   caller  ----------------------------->  engine
           <-----------------------------
             outputs: sockets, bytes to send, HTTP requests, events
```

That is why the same code runs in a browser tab, in an iOS broadcast extension and in a test that fast-forwards a week. `now` is always milliseconds from any clock that does not go backwards. The receiver also takes the date, once, for "last seen" and for the guess budget.

Both engines follow one pattern. After any call, drain `poll()` until it returns `None`, then sleep until `deadline()` or the next input, and call `tick(now)` when the deadline has come. An engine keeps all its waiting to itself: when it says `Open`, the caller opens the socket now.

Both name their own sockets. `Open { socket, url }` gives a new `SocketId`, and the caller reports with it:

```rust
engine.opened(now, socket);
engine.frame(now, socket, Frame::Binary(bytes));      // or Frame::Text, for ping and pong
engine.closed(now, socket, Some(1001));               // None when it never opened or just broke
engine.http_done(now, request.id, Some(HttpResponse { status, retry_after, body }));
```

Everything in the public API is an owned type. There are no lifetimes and no generics to bind.

### `SenderLink`: one sender talking to one receiver

```rust
let mut link = SenderLink::new(identity, profile, target, now);
let id = link.send(now, Body::MediaLoad(load));       // the app wants something
link.fetch_ice_servers(now);                          // before a mirror
link.set_addresses(now, &addresses);                  // discovery has news
link.hurry(now);                                      // the network is back: skip the back-off
link.close(now);
```

`Target` is `Link(PairingLink)`, `Code { receiver, code, relay, direct }` or `Paired { pairing, direct }`. For a code, ask the relay first: `api::resolve_code` writes the request and `api::resolved_code` reads the answer. `api::relay_info` says how long the codes of that relay are.

The link tries the direct addresses first and the relay 300 ms later, uses the first way that works, and moves the same channel to another way when that one goes. Commands wait while it reconnects, for as long as a request may take.

| `SenderOutput` | The caller |
| --- | --- |
| `Open`, `Send`, `Close` | does that to a WebSocket |
| `Http(HttpRequest)` | makes the request and calls `http_done` |
| `Save(Pairing)`, `Forget(DeviceId)` | updates its stored pairings (`Pairing::to_bytes`). One with `guest` set lives no longer than the app or the tab |
| `Event(SenderEvent)` | updates its UI |

`SenderEvent` has the `Phase` of the link (`Connecting`, `WaitingForApproval`, `Ready`, `Reconnecting`, `Ended`), the receiver going on and offline, its `hello`, approval, `caps`, `status`, the outcome of each request, WebRTC candidates in the right order, tokens and ICE servers, and `Ended(Failure)`, which says which of a small set of plain reasons applies.

`link.hold()`, called right after `new`, stops a first contact once the receiver is reached and before it asks anyone for permission (`Phase::Reached`). `link.proceed(now)` goes on. That lets an app connect while the person still picks what to cast. `link.rename(now, name)` changes the name that the receiver asks about, and a receiver that knows the device already hears of it at once.

`SenderEvent::SwitchedOff` says that the receiver has said goodbye because it is being switched off. The link goes on looking for it, so the phase is `Reconnecting`, and `link.is_switched_off()` stays true until it is back. A receiver that loses its power says nothing. In Swift and Kotlin only `isSwitchedOff()` says it: look there when the phase becomes `Reconnecting`.

### `Receiver`: one receiver and all its senders

```rust
let mut rx = Receiver::new(identity, profile, settings, stored_state, now, wall_clock)?;
let socket = rx.accept_direct(now);                   // a sender has connected to our own port
rx.answer(now, prompt.id, true, Some(true));          // a person has answered
rx.input();                                           // a key press or touch: prompts may have buttons
rx.player(now, PlayerUpdate { .. });                  // what the media player is doing
rx.player_data(now);                                  // data is coming in, however slowly
rx.rtc_answer(now, generation, sdp);
rx.hurry(now);                                        // the network is back, or the device woke up
rx.end_session(now);
rx.cover(now, true);                                  // a page from the local API is on top
```

`Settings` holds the relay, the `Policy`, the addresses for the link, and limits. There is a setter for each thing that can change (`set_policy`, `set_relay`, `set_caps`, ...), and a getter for each thing the local API shows (`status`, `offer`, `prompt`, `devices`, ...).

| `ReceiverOutput` | The caller |
| --- | --- |
| `Open`, `Send`, `Close`, `Http` | does that, as for a sender |
| `Store(bytes)` | stores the bytes before it goes on to the next output, and passes them to `new` next time. They hold no secrets |
| `Event(ReceiverEvent)` | updates the screen and the player |

`ReceiverEvent` covers the relay, the `Offer` to show, approval prompts, `status`, paired devices, and orders for the player (`Open`, `Load`, `Play`, `Pause`, `Seek`, `Volume`, `RtcOffer`, `RtcIce`, `Halt`, `Close`).

The engine owns the session rules: who may cast, takeover, timeouts, what happens to `play` while loading, and `status` with its `rev`. The app owns the pixels.

### With sockets: feature `net`

```rust
let net = Net::new(&TlsOptions { extra_ca, pinned })?;
let (sender, updates) = net.run_sender(|now| SenderLink::new(identity, profile, target, now));
sender.send(Body::Pause { sid: None }).await;

let (receiver, events) = net.run_receiver(|now| Receiver::new(..).unwrap(), |state| save(state));
receiver.with(|rx, now| rx.rotate(now)).await;        // any call, on the engine's own task
serve_direct(bind(27272).await?, receiver.clone()).await?;
receiver.accept(websocket);                           // or one that another HTTP server has upgraded
```

Everything at once, whatever system it speaks:

```rust
let (backend, io) = backend::contrail(identity, profile, pairings);
let mut hub = Hub::new();
hub.add(backend);                                     // and any others
let (hub, updates) = net.run_hub(hub, io.clone());    // `io.found` and `io.lost` are for discovery
let devices = hub.with(|hub, _| hub.devices()).await;
```

An engine says goodbye and stops when its last handle is dropped. TLS trusts the system's authorities, plus an authority of your own or one pinned certificate for a self-hosted relay. `ws` and `http` are used only for direct connections and where section 5.1 of the protocol says so. There is no support for HTTP proxies.

### On the local network: feature `mdns`

`mdns::Advertiser::show(&rx.advertisement())` at each new `Offer`, and `mdns::Browser` for `Found(Discovered)` and `Lost(DeviceId)`. `discovery` has the TXT record without the sockets, for platforms with a system API of their own.

### In Swift and Kotlin: `contrail-ffi`

`SenderLink` and `Receiver` again, with the same loop and the same names in the style of each language, and typed records for everything that goes in or out. The app opens the sockets with `URLSession` or OkHttp. [`contrail-ffi/README.md`](contrail-ffi/README.md) says how to put it into an Android app and an Xcode project, and has a complete loop for each language.

## Other casting systems

`backend::Backend` is the one interface for finding devices, asking what they can do and running a cast. `backend::Hub` merges any number of backends into one device list and one set of commands. `backend::contrail` makes the first backend, over `SenderLink`s, and a `ContrailIo` for the program that has the sockets, which can be `Net::run_hub`. Google Cast and AirPlay are in [`interop/`](../interop). Nothing in the protocol or the engines knows about them.

## What the crate leaves to its caller

- **Keys.** `Identity::to_bytes` holds the private keys. Store them in the most private place the platform has.
- **The media connection.** The engines carry SDP and candidates, and count the seconds. WebRTC and the file data channel of section 13 are the app's.
- **Wording.** Errors are enums. Their texts are for logs.

## Tests

```bash
cargo test -p contrail-core --all-features
```

`tests/` runs whole conversations through `contrail_testkit::World`: a relay, a receiver and any number of senders in one thread, with a clock that the test turns and a network that loses, repeats and delays what the test says. `robustness.rs` throws damaged frames and sealed nonsense at both engines, and checks that everyone agrees again after random schedules (`CONTRAIL_SEEDS=5000` for a long run). `vectors.rs` checks `spec/vectors`, which are made by a separate implementation. `mdns.rs` needs a network with multicast.

The bindings have a test program in each language:

```bash
core/build-bindings.sh
core/contrail-ffi/tests/run.sh kotlin
core/contrail-ffi/tests/run.sh swift
```

The conformance suite drives the crate over real sockets:

```bash
cargo build -p contrail-testkit
cd spec/conformance
bun src/main.ts vectors -- ../../target/debug/contrail-testkit
bun src/main.ts client -- ../../target/debug/contrail-testkit
```

## Building

```bash
core/build-wasm.sh          # writes core/contrail-wasm/pkg
core/build-bindings.sh      # writes Swift and Kotlin sources to core/contrail-ffi/generated
core/build-bindings.sh android    # and the libraries for Android
core/build-bindings.sh apple      # and a Swift package with an XCFramework, on a Mac
```
