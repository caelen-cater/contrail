# Contrail core

The protocol, once, in Rust. Everything that has to be right on every platform lives here: identity, encryption, pairing, the relay client, channels, sessions and discovery. Apps add screens, video and sockets.

| Crate | What it is |
| --- | --- |
| `contrail-core` | The protocol. No I/O unless a feature asks for it |
| `contrail-wasm` | JavaScript bindings (wasm-bindgen) |
| `contrail-ffi` | Swift and Kotlin bindings (UniFFI) |
| `contrail-testkit` | The program the conformance suite drives, and helpers for tests |

`contrail-core` features: `net` (tokio WebSocket and HTTP drivers, LAN listener), `mdns` (discovery and advertising). Neither builds for WASM. The default is none.

## How it is put together

The two engines, `SenderLink` and `Receiver`, are state machines without I/O, clocks or threads. The caller tells them what happened and what time it is, and asks what to do next:

```
             bytes in, clock, commands
   caller  ----------------------------->  engine
           <-----------------------------
             outputs: bytes to send, timers, events
```

That is why the same code runs in a browser tab, in an iOS broadcast extension and in a test that fast-forwards an hour. `now` is always milliseconds from any clock that does not go backwards. Where wall-clock time matters it is a separate argument.

Both engines follow one pattern. After any call, drain `poll()` until it returns `None`, then sleep until `deadline()` or the next input, and call `tick(now)` when the deadline passes.

### `SenderLink`: one sender talking to one receiver

```rust
let mut link = SenderLink::new(identity, profile, Target::Link(pairing_link), now);
link.opened(now, Transport::Relay { host });     // the socket connected
link.frame(now, Frame::Binary(bytes));           // it delivered something
link.closed(now, code);                          // it dropped
let id = link.send(now, Command::Load { .. });   // the app wants something
link.poll()  -> Option<SenderOutput>
link.tick(now); link.deadline() -> Option<Millis>
```

`Target` is `Link(PairingLink)`, `Code { receiver, public, secret }` or `Paired(Pairing)`.

`SenderOutput`:

| Output | The caller |
| --- | --- |
| `Send(Frame)` | writes it to the socket |
| `Connect { after }` | opens the socket (again) after that many milliseconds |
| `Disconnect` | closes the socket. The link is finished |
| `Save(Pairing)`, `Forget(DeviceId)` | updates its stored pairings |
| `Event(SenderEvent)` | updates its UI |

`SenderEvent` covers sign-in to the relay (with the HTTP token), the receiver going on and offline, the peer's `hello`, approval, `caps`, `status`, answers to commands, `rtc.*`, the session closing, and the link ending with a `Failure` that says which of a small set of plain reasons applies.

### `Receiver`: one receiver and all its senders

```rust
let mut rx = Receiver::new(identity, profile, caps, stored_state, settings, now, wall_clock);
rx.relay_opened(now); rx.relay_frame(now, frame); rx.relay_closed(now, code);
let conn = rx.direct_opened(now); rx.direct_frame(now, conn, frame); rx.direct_closed(now, conn);
rx.code_registered(now, Ok(CodeGrant { .. }));
rx.answer_approval(now, id, Answer::Allow { remember: true });
rx.player(now, PlayerUpdate { .. });              // what the media player is doing
rx.end_session(now, EndReason::Receiver);
rx.poll() -> Option<ReceiverOutput>
```

`ReceiverOutput` covers frames for the relay socket or a direct one, connecting, registering the public half of a code over HTTP, storing state, and `ReceiverEvent`: the offer to show, approval prompts, and orders for the player (`Open`, `Load`, `Play`, `Pause`, `Seek`, `Volume`, `RtcOffer`, `RtcIce`, `Close`).

The engine owns the session rules (who may cast, takeover, timeouts, `status` with its `rev`). The app owns the pixels.

## Other casting systems

`backend::Backend` is the one interface for finding devices, asking what they can do and running a session. `backend::Hub` merges any number of backends into one device list. Contrail itself is the first backend. AirPlay and Google Cast become others. Nothing in the protocol or the engines knows about them.

## Building

```bash
cargo test -p contrail-core --all-features
core/build-wasm.sh          # writes core/contrail-wasm/pkg
core/build-bindings.sh      # writes Swift and Kotlin sources to core/contrail-ffi/generated
```
