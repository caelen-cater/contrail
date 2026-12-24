# Conformance driver protocol

The suite tests a client through a small program, the **driver**, that wraps it. Write one for your language (about 200 lines), and the suite can check your client the same way it checks the Rust core. The core's own driver is `core/contrail-testkit`.

The suite starts the driver and talks to it in JSON, one object per line: requests on its standard input, answers and events on its standard output. Standard error is for logs. The driver exits when its standard input closes.

```
suite   -> {"id":1,"do":"identity","idSeed":"00..","staticKey":"11.."}
driver  -> {"id":1,"ok":true,"idk":"..","xpk":"..","deviceId":".."}
driver  -> {"id":2,"ok":false,"error":"bad_request"}
driver  -> {"event":"status","handle":1,"body":{...}}
```

Byte strings are lower-case hex. Where a CBOR value is written as JSON, a byte string is `{"$bytes":"<hex>"}`. A driver answers `"error":"unknown"` to a request it does not know, and the suite then skips the tests that need it and says so.

`hello` is always first: `{"do":"hello"}` gives `{"name":"contrail-core","version":"0.1.0","roles":["sender","receiver"],"vectors":true}`.

## Functions

They hold no state. `vectors` mode uses them to check a client against `spec/vectors`.

| `do` | In | Out |
| --- | --- | --- |
| `identity` | `idSeed`, `staticKey` (32 bytes each) | `idk`, `xpk`, `deviceId`, `fingerprint`, `proof` |
| `verify_proof` | `idk`, `xpk`, `proof` | `valid` |
| `relay_auth` | `idSeed`, `host`, `room`, `role`, `nonce` | `sig` |
| `envelope.encode` | `envelope` | `bytes` |
| `envelope.decode` | `bytes` | `envelope`, or an error |
| `message.encode` | `message` | `bytes` |
| `message.decode` | `bytes` | `message`, or an error |
| `code.parse` | `text` | `public`, `secret`, or an error |
| `link.parse` | `url` | `deviceId`, `relay` (text, or null when there is none), `direct` (list), `secret` |
| `link.build` | `deviceId`, `relay` (or null), `direct`, `secret` | `url` |
| `relay.host_value` | `relay` | `host` |
| `psk` | `kind` (`qr` or `code`), `ikm` | `psk` |
| `cpace` | `role` (`a` or `b`), `prs`, `sid`, `ci`, `scalar`, `peer`, `ada`?, `adb`? | `share`, `isk`, or an error |
| `cpace.ci` | `sender`, `receiver`, `public` | `ci` |
| `noise` | `p`, `sender`, `receiver`, `ch`, `psk`?, `initiator`, `responder` | `messages`, `hash`, `transport` |

For `noise`, `initiator` and `responder` are `{ "static": ..., "ephemeral": ..., "payloads": [...] }` with private keys and the plaintext payload of each message that side sends. The driver runs both sides and returns the handshake messages in order, the handshake hash, and `transport`: the ciphertext of the 5 bytes `hello` as the first message in each direction, initiator first.

## Sender under test

The driver runs a real sender over real sockets. The suite plays the relay and the receiver.

| `do` | In | Out |
| --- | --- | --- |
| `sender.start` | `target`, `identity`?, `name`? | `handle` |
| `sender.send` | `handle`, `type`, `body` | `answer`: the `type` and `body` that came back, or null at once for a type that has no answer. An error if nothing came |
| `sender.stop` | `handle` | |

`target` is `{"link": "<url>"}`, `{"code": "K7 4M9X", "relay": "<relay host>"}` or `{"pairing": ...}`, where the last is the `pairing` from an earlier `paired` event, passed back unchanged. `identity` is `{"idSeed","staticKey"}`. Without it the driver makes one.

Events, all with `handle`:

| `event` | Fields |
| --- | --- |
| `pair.state` | `body` |
| `paired` | `pairing`: whatever the client would store, for a guest too |
| `forgotten` | |
| `caps`, `status`, `session.close`, `rtc.answer`, `rtc.ice` | `body` |
| `presence` | `online` |
| `failed` | `reason`: `bad_code`, `rate_limited`, `unpaired`, `denied`, `offline`, `relay`, `timeout`, `busy`, `unsupported`, `identity` |

## Receiver under test

The suite plays the relay and any number of senders. There is no media player: the driver reports what the player was told, and the suite says what it does.

| `do` | In | Out |
| --- | --- | --- |
| `receiver.start` | `relay` (or null), `direct` (bool), `identity`?, `name`?, `policy`?, `caps`?, `state`? | `handle`, `deviceId`, `port`? |
| `receiver.approve` | `handle`, `approval`, `allow`, `remember` | |
| `receiver.policy` | `handle`, `policy` | |
| `receiver.rotate` | `handle` | |
| `receiver.player` | `handle`, `state`, `position`?, `duration`?, `live`?, `seekable`?, `error`? | |
| `receiver.rtc_answer` | `handle`, `gen`, `sdp` | |
| `receiver.end` | `handle` | |
| `receiver.stop` | `handle` | `state`: whatever the client would store, to pass to a later `receiver.start` |

`policy` is the `Policy` of `openapi/receiver.yaml`.

Events, all with `handle`:

| `event` | Fields |
| --- | --- |
| `offer` | `code` (or null), `url` |
| `approval` | `approval` (an id), `name`, `method`, `number`? |
| `approval.closed` | `approval` |
| `player` | `order`: `open`, `load`, `play`, `pause`, `seek`, `volume`, `rtc.offer`, `rtc.ice` or `close`. Orders carry the fields of the message they come from, under the same names |
| `online` | `online`: whether it is signed in to its relay |
