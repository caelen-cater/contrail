# Contrail protocol, version 1

This is the whole wire protocol: how devices identify themselves, find each other, pair, talk through a relay or directly, and control a cast. If the code and this document disagree, one of them has a bug.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as in RFC 2119.

Companion files:

| File | What it holds |
| --- | --- |
| [`contrail.cddl`](contrail.cddl) | Every CBOR structure, machine readable (RFC 8610) |
| [`openapi/relay.yaml`](openapi/relay.yaml) | The relay's HTTP API |
| [`openapi/receiver.yaml`](openapi/receiver.yaml) | The receiver's local HTTP API |
| [`vectors/`](vectors/) | Test vectors for every encoding and every cryptographic step |
| [`conformance/`](conformance/) | The suite that checks a relay, a client or a receiver against this document |

## Contents

1. [Terms](#1-terms)
2. [Conventions](#2-conventions)
3. [Identity](#3-identity)
4. [Envelopes](#4-envelopes)
5. [Relay](#5-relay)
6. [Direct connections](#6-direct-connections)
7. [Discovery](#7-discovery)
8. [Pairing](#8-pairing)
9. [Channels](#9-channels)
10. [Messages](#10-messages)
11. [Sessions](#11-sessions)
12. [Mirroring](#12-mirroring)
13. [File casts](#13-file-casts)
14. [Versions and compatibility](#14-versions-and-compatibility)
15. [Errors](#15-errors)
16. [Limits and timers](#16-limits-and-timers)
17. [Security notes](#17-security-notes)

## 1. Terms

- **Device**: one install of a Contrail app. It has one identity.
- **Receiver**: a device that shows things. **Sender**: a device that casts to a receiver. An app can be both, but in any one channel it is one or the other.
- **Relay**: a server that passes sealed envelopes between a receiver and its senders. It is not trusted with content.
- **Room**: the place on a relay where one receiver and its senders meet. It is named after the receiver's device ID.
- **Channel**: one encrypted conversation between one sender and one receiver. A sender can have several.
- **Session**: one cast. A receiver has at most one session at a time, whatever the number of channels.

## 2. Conventions

**CBOR.** All binary structures are CBOR (RFC 8949) maps with text keys. Writers MUST use core deterministic encoding (RFC 8949, section 4.2.1): shortest integers, definite lengths, map keys sorted by their encoded bytes. Readers MUST accept any valid CBOR with definite lengths whose map keys are text, in unknown fields too. They MUST refuse a map with a key that is not text or that is there twice, wherever in the structure it is. Without that rule, looking for duplicates among keys of any kind costs a reader far more than the bytes cost a stranger. A reader MAY refuse nesting deeper than 64 levels. Version 1 uses no floating point numbers and no tags.

**Units.** Times and positions are unsigned integers in milliseconds unless the field name says otherwise. Volume is an integer from 0 to 100.

**Text.** Text is UTF-8. Names shown to people are at most 64 bytes. Longer names are cut at a character boundary by the writer. A reader that shows a peer's text MUST treat it as plain text and strip control characters.

**Optional fields** are left out when they have no value. `null` is only used where this document says so.

**Structured byte strings.** Where this document signs or hashes several values together, the input is the deterministic CBOR encoding of an array whose first item is a fixed label. In this document that is written `cbor([...])`. The label separates one use from another, and the array makes the boundaries unambiguous.

**Encodings.** `base32` is RFC 4648 base32 in lower case with no padding (`a`-`z`, `2`-`7`). `base64url` is RFC 4648 base64url with no padding.

## 3. Identity

Each install creates, on first launch, and keeps:

- an **identity key**: an Ed25519 key pair (RFC 8032). `idk` is the 32-byte public key.
- a **static key**: an X25519 key pair (RFC 7748) used for Noise. `xsk` is the private key, `xpk` the 32-byte public key.

The two are independent random keys. The identity key vouches for the static key with a **key proof**:

```
proof = Ed25519-Sign(identity private key, cbor(["contrail static key v1", xpk]))
```

The **device ID** is the first 20 characters of

```
base32(SHA-256(cbor(["contrail device id v1", idk])))
```

That is 100 bits. The device ID is a routing label, not proof of identity. Once two devices are paired, each one stores the other's full `idk` and `xpk`, and trust rests on those keys alone.

The **key fingerprint** is `base64url(SHA-256(idk))`, 43 characters.

Verifiers MUST reject Ed25519 public keys and signatures that are not canonically encoded, MUST reject small-order `idk` values, and MUST reject an X25519 exchange whose result is all zeros.

## 4. Envelopes

Everything on a WebSocket, except keepalives, is an **envelope**: one CBOR map in one binary frame.

| Key | Type | Meaning |
| --- | --- | --- |
| `v` | uint | Protocol version, `1` |
| `from` | text | Device ID of the writer, or `relay` |
| `to` | text | Device ID of the reader, or `relay` |
| `type` | text | Envelope type, below |
| `seq` | uint | Sequence number, below |
| `ch` | bytes, 16 | Channel ID. Present on every envelope between devices, absent on `relay.*` envelopes |
| `body` | bytes | Depends on `type` |

An encoded envelope MUST NOT be larger than 65,536 bytes.

Envelope types:

| Type | Between | `body` |
| --- | --- | --- |
| `relay.*` | device and relay | CBOR map, in the clear (section 5) |
| `pake.a`, `pake.b` | sender and receiver | CBOR map, CPace shares (section 8.3) |
| `hs.1`, `hs.2`, `hs.3` | sender and receiver | Noise handshake (section 9) |
| `msg` | sender and receiver | Noise transport message (section 9.4) |
| `bye` | sender and receiver | CBOR map, an unauthenticated hint that a channel is gone (section 9.6) |

A device MUST ignore:

- an envelope whose `type` it does not know
- an envelope whose `to` is not its own ID, except `relay.challenge` (section 5.2)
- an envelope whose `from` is not the peer the channel belongs to
- a `relay.*` envelope whose `from` is not `relay`, and every `relay.*` envelope on a direct connection

`seq` on a `msg` is the Noise nonce (section 9.4). On `pake.*` and `hs.*` it is `0`. On `relay.*` and `bye` it is a counter the writer picks, used only so that a `relay.error` can point at the envelope it is about.

The relay reads `v`, `from`, `to` and `type`, copies `seq` and `ch` into errors, and never looks at `body` unless `to` is `relay`. It forwards envelopes byte for byte.

## 5. Relay

A relay authenticates devices, tracks who is online, routes envelopes inside a room, resolves the public half of typed codes, hands out short-lived TURN credentials, and serves the web sender. It stores no messages.

### 5.1 Addresses

A relay is named by its **relay host**. That is `host` or `host:port`, and clients then use `https` and `wss`, except that they use `http` and `ws` when the host is `localhost`, `127.0.0.1` or `[::1]`. When a relay uses the other scheme, its relay host is the full origin, such as `http://192.168.1.5:8080`. This form appears in `r` (QR link and TXT record) and in stored pairings.

Plain HTTP is for development and closed networks. It does not weaken the encryption between devices, but browsers will not share a screen from a plain HTTP page.

The **host value** of a relay is `host` or `host:port` without a scheme, in lower case, with the port left out when it is the default for the scheme (443 for `https`, 80 for `http`). It is what `new URL(origin).host` gives and what a `Host` header carries. Wherever a relay host is signed or sent in a message (`relay.auth`, `relay.challenge`, `/.well-known/contrail`), it is the host value.

### 5.2 Socket

```
GET /v1/ws?room=<receiver device ID>     (WebSocket upgrade)
```

One socket belongs to one room. A receiver opens its own room and keeps it open. A sender opens the room of the receiver it wants to talk to, and opens one socket per receiver. The room is in the URL so that a relay can pick the right server for a room before it accepts the socket.

#### Signing in

1. The relay sends `relay.challenge`: `nonce` (32 random bytes), `host` (its host value), `time` (Unix milliseconds) and `proto` (list of protocol versions it speaks). It does not know the device yet, so `to` is the room. A device accepts a `relay.challenge` whatever its `to` is.
2. The device answers with `relay.auth`:

   | Key | Type | Meaning |
   | --- | --- | --- |
   | `key` | bytes, 32 | `idk` |
   | `role` | text | `receiver` or `sender` |
   | `host` | text | The host value of the address the device dialled |
   | `sig` | bytes, 64 | `Ed25519-Sign(identity private key, cbor(["contrail relay auth v1", host, room, role, nonce]))` |
   | `app` | text, optional | App name and version, for the operator's logs |

   The device MUST work out `host` from the address it dialled and MUST NOT copy it from `relay.challenge`, whose `host` is for logs only. That is what stops one relay from passing on a sign-in to another.

3. The relay checks that `host` is one of its own names, the signature, that `from` is the device ID of `key`, and that the role fits: a `receiver`'s device ID MUST equal the room, a `sender`'s MUST NOT. It then sends `relay.ready`:

   | Key | Type | Meaning |
   | --- | --- | --- |
   | `id` | text | The device ID the relay worked out |
   | `online` | bool | For a sender, whether the receiver is in the room. For a receiver, `true` |
   | `peers` | list of text | For a receiver, the device IDs of the senders in the room. Absent for a sender |
   | `token` | text | Bearer token for the HTTP API (section 5.4) |
   | `expires` | uint | When the token expires, Unix milliseconds |
   | `ping` | uint | The longest time between keepalives, in seconds |

A relay configured with no name of its own MAY accept the value of the request's `Host` header. That is for development only.

A socket that has not signed in within 10 seconds is closed with 4002. A malformed `relay.auth`, or one with another `v`, is closed with 4000. One that fails a check in step 3 is closed with 4003. Before `relay.ready` a device sends exactly one binary frame, `relay.auth`. Any other binary frame closes the socket with 4000.

#### Routing

For each binary frame after `relay.ready`, the relay applies the first rule that fits:

1. Larger than 65,536 bytes: close with 4009. A server that enforces the size below the relay MAY close with 1009 instead.
2. Not a CBOR map with `v`, `from`, `to`, `type`, `seq` and `body` of the right types: close with 4000.
3. `from` is not the device's own ID: `relay.error`, code `not_allowed`.
4. `to` is `relay`: answer `relay.token`. Ignore every other type.
5. `type` starts with `relay.`: `not_allowed`.
6. A sender's `to` is not the room, or a receiver's `to` is the room: `not_allowed`, whether or not the addressee is present.
7. `type` is `pake.a` and the sender's address is over its limit (section 16): `rate_limited`.
8. The addressee has no socket in the room: `peer_offline`.
9. Otherwise forward the frame unchanged, whatever its `v` and `type`, to every socket the addressee has in the room.

Errors and answers go only to the socket that sent the frame. The relay MUST NOT store envelopes. If it has to ask another server before it can apply a rule, such as 7, only the socket that sent the frame waits, and what it sent before it closed still arrives.

A sender MAY have several sockets in a room, for example one for each browser tab. Each gets every envelope addressed to that sender, and ignores the channels it does not know. A receiver has one socket: when a second one signs in for the same receiver, the relay closes the first with 4001.

#### Presence

`relay.peer` (`id`, `online`) tells senders when the receiver enters or leaves the room, and tells the receiver when a sender's first socket opens or its last socket closes.

When a receiver's socket goes, the relay MUST wait 2 seconds before it tells senders, and MUST have told them within 5. A socket counts as gone as soon as the relay decides to close it. During the wait, a sender that signs in gets `online` `true`, and an envelope for the receiver is answered with `peer_offline`. If the receiver signs in again during the wait, no `relay.peer` is sent. Replacing a receiver's socket (4001) is not an absence and sends no `relay.peer`. Changes to senders are told to the receiver at once.

A sender shows presence from `relay.ready` and `relay.peer` only, not from `peer_offline`.

#### Keepalive

A device sends the text frame `ping` at least as often as `relay.ready` says. It MAY send it more often, but not more than once every 15 seconds unless `relay.ready` asks for that or it has a reason to doubt the socket, such as waking from sleep. The relay answers with the text frame `pong`. `ping` is allowed at any time, before sign-in too, and does not extend the 10 seconds.

A device that gets no `pong` within 10 seconds reconnects. A signed-in socket that has sent no `ping` for three intervals is closed with 4002, before a fourth has passed. Envelopes do not count as a `ping`.

These are the only text frames in the protocol. Any other text frame closes the socket with 4000.

#### Relay errors

`relay.error` holds `code`, `message` and, when it is about an envelope, `re`: a map with that envelope's `to`, `seq` and `ch`.

#### Close codes

| Code | Name | What the device does |
| --- | --- | --- |
| 1000, 1001 | normal, going away | Reconnect with back-off |
| 4000 | bad request | Do not retry unchanged. This is a bug |
| 4001 | replaced | Another receiver uses this identity. Wait at least 30 seconds before retrying |
| 4002 | timed out | Reconnect with back-off |
| 4003 | sign-in failed | Do not retry unchanged. Wrong relay host or wrong key |
| 4008 | too many requests | Wait at least 30 seconds |
| 4009, 1009 | envelope too large | Reconnect, and do not send it again |

A relay MAY cut off a device that does not read what is sent to it.

Any other code, and a connection that ends or is refused without one (1006 in browsers), is treated like 1001. A device acts on 4001 only when it arrives on the socket it is using now.

Back-off starts at 500 ms, doubles up to 30 seconds, and has 50% random jitter. It starts again from 500 ms only after a socket has stayed signed in for 30 seconds, or when the device learns that its network is back or that it has just woken up. The device SHOULD then connect at once, and give up an attempt from before that has had no answer.

### 5.3 HTTP API

```
GET  /v1/ws                     device socket
POST /v1/pair/code              a receiver registers the public half of a code
GET  /v1/pair/code/:code        resolve it to a device ID
POST /v1/turn                   short-lived TURN credentials
GET  /c/:deviceId, GET /send    web sender
GET  /.well-known/contrail      relay version and capabilities
```

Bodies are JSON. The full definition is in [`openapi/relay.yaml`](openapi/relay.yaml). Errors are `{ "error": { "code": "...", "message": "..." } }`:

| Status | Code | When |
| --- | --- | --- |
| 400 | `bad_request` | Malformed body, room, code or device ID. Codes are upper case, device IDs lower case |
| 401 | `unauthorized` | Missing, wrong or expired token |
| 403 | `not_allowed` | A sender's token on `POST /v1/pair/code` |
| 404 | `not_found` | No such code or route, or a feature this relay does not list. `/v1/turn` always exists |
| 426 | `bad_request` | `/v1/ws` without an upgrade. Checked after `room` and after the rate limit |
| 429 | `rate_limited` | Too many requests. Carries `Retry-After`, in seconds |
| 5xx | `internal` | Clients retry with back-off |

Every answer from `/v1` and `/.well-known/contrail`, errors included, carries `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers: Retry-After`. Preflights allow `GET` and `POST` and the headers `Authorization` and `Content-Type`.

**`POST /v1/pair/code`** needs a receiver's token. The body is `{}` for a new code, or `{ "renew": "K7" }` to keep one. The answer is `{ "code": "K7", "ttl": 600 }`, `ttl` in seconds.

- The relay picks the code, because only it knows which ones are free. It picks at random among the free codes of the shortest length that is less than half full, starting at 2 characters.
- A device has at most one code. The registration lasts `ttl` seconds whether or not the device's socket stays open, and MUST survive a restart of the relay. It resolves from the moment the answer is sent.
- `{}` picks a new code. The old one stops resolving at once, and it and every earlier code of the device can no longer be renewed.
- `renew` with the code the device has, or with its own code that expired less than 10 minutes ago, keeps that code. `renew` with any other code gives the code the device has now, or a newly picked one if it has none. A relay never grants a code because it was asked for by name.
- A released or expired code rests for 10 minutes. It does not resolve, it MUST NOT go to another device, and it counts as taken when picking and when working out how full a length is.

A receiver sends `renew` as soon as it gets `relay.ready`, and again each time half of `ttl` has passed. It has one of these requests in flight at a time. If the answer holds a code other than the one it shows, it replaces its typed code (section 8.1).

**`GET /v1/pair/code/:code`** needs no token. It answers `{ "deviceId": "..." }`, or 404.

**`POST /v1/turn`** needs any token. It answers `{ "iceServers": [...], "ttl": 3600 }`. `iceServers` has the shape of WebRTC's `RTCIceServer` list. It names no TURN server when the relay has none, or has reached the amount its operator is willing to pay for. It then holds STUN servers alone, or nothing. Credentials last at most one hour.

**`GET /c/:deviceId`** serves the web sender for any well-formed device ID, whether or not the device exists. `GET /send` serves the same page, ready for a typed code. `GET /` does too, unless the relay has a site there, which then has to offer a field for the code.

**`GET /.well-known/contrail`** answers

```json
{
  "software": "contrail-relay-bun/0.1.0",
  "protocol": [1],
  "host": "contrail.sh",
  "features": ["pair-code", "turn", "web"],
  "maxEnvelope": 65536,
  "codeLength": 6
}
```

`features` says what this relay has:

| Name | The relay |
| --- | --- |
| `pair-code` | gives out typed codes and finds the receiver that has one |
| `turn` | has a TURN server and gives out credentials for it, up to what its operator is willing to pay for. A relay that only names STUN servers MUST NOT list this |
| `web` | serves the web sender |

`codeLength` is optional: the number of characters in the longest code this relay has given out and not yet forgotten, both halves together. A sender app can then connect as soon as a code is complete. Without it, the app waits for the person to press a button, because `K74M9X` may be the beginning of a longer code, and a wrong guess is not free.

A relay MAY also serve `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`, so that installed apps open its links. Operators set their content. They are 404 otherwise.

### 5.4 Tokens

A token is opaque to devices. It stands for one device ID, one role and one room, and lasts at most one hour. It is sent as `Authorization: Bearer <token>`.

A token works until `expires`, whether or not the socket it came from is still open. A fresh token does not cancel an older one, and a socket stays signed in after its token has expired. A device works out how long a token has left from `time` in `relay.challenge` plus the time that has passed since, never from its own clock.

A device gets a fresh token by sending `relay.token` with an empty map to `relay`. The relay answers with `relay.token` (`token`, `expires`). On a 401 a device gets a fresh token and repeats the request once.

## 6. Direct connections

A receiver listens for WebSockets on the local network, on the port it advertises (section 7):

```
ws://<address>:<port>/v1/ws
```

The default port is 27272. If it is taken, the receiver uses another, advertises that one, and shows it in its settings. The receiver's local HTTP API ([`openapi/receiver.yaml`](openapi/receiver.yaml)) is on the same port.

There is no relay in between, so there are no `relay.*` envelopes. The sender starts with `pake.a` or `hs.1` straight away. Everything else is the same. The sender sends `ping` at least every 30 seconds, and the receiver takes the relay's part: it answers `pong` and closes a socket that has been silent for 90 seconds.

The channel's encryption does not depend on the transport, so a plain `ws` connection is as safe as one through a relay.

A sender that can reach a receiver both ways SHOULD try the direct address first and start the relay connection 300 ms later. What it does next depends on the handshake:

- **Paired (`ik`)**: it MAY run a handshake on both, keep whichever finishes first, and close the other channel with `bye` reason `done`.
- **First contact (`qr`, `code`)**: only the sockets race. The first path that is ready (a direct socket that has opened, or `relay.ready` with `online` `true`) carries the pairing, and the sender closes the other before it sends `pake.a` or `hs.1`.

A browser page served over HTTPS cannot open these sockets, so web senders always use the relay for control messages.

## 7. Discovery

Receivers advertise the DNS-SD service type `_contrail._tcp` in `local.` over multicast DNS. The port is the direct WebSocket port. The instance name is the display name, cut at a character boundary to 63 bytes, the longest DNS label. The TXT record holds:

| Key | Example | Meaning |
| --- | --- | --- |
| `v` | `1` | Protocol versions, comma separated |
| `id` | `mfrggzdfmztwq2lknnwg` | Device ID |
| `n` | `Kitchen TV` | Display name |
| `fp` | 43 characters | Key fingerprint |
| `c` | `url,mirror,file` | Modes the receiver supports |
| `r` | `contrail.sh` | Home relay host (section 5.1). Absent when it has none |
| `pc` | `K7` | Public half of the current code. Absent when typed codes are off |

Readers MUST ignore unknown keys. Nothing in a TXT record is trusted: a sender that has paired with `id` checks the keys in the handshake, and a sender that has not pairs first.

Discovery is a convenience. A sender MUST work on a network that blocks multicast, through the QR code or the typed code.

## 8. Pairing

Pairing turns something a person can see on the receiver into a shared key, and uses that key to authenticate the first Noise handshake.

### 8.1 What the receiver shows

The receiver holds one **pairing offer** at a time:

- a **pairing secret**: 16 random bytes, for the QR code
- a **typed code**: a public half from the relay and a secret half made on the device

It replaces the whole offer:

- when it starts
- after a new sender is turned down (section 8.4), whatever the `rotateCode` policy says
- when asked to through the local API
- if the `rotateCode` policy is on, which is the default: after a session ends and its owner did not open another in its place, and when the offer is 60 minutes old

It replaces only the typed code, and keeps the pairing secret:

- after 5 wrong guesses at the typed code
- when the relay gives it a different public half

Replacing the typed code replaces both halves. The receiver asks the relay for a new public half with `{}`, and shows no typed code until the answer is there. Otherwise someone who still has the old code in mind would find this receiver and spend one of its guesses.

A pairing is under way from its first `pake.a` or `hs.1` until its handshake is done. One that started from the previous offer MAY still finish for 30 seconds, unless the offer was replaced because of wrong guesses or because a sender was turned down. A finished handshake no longer depends on the offer: a change of offer does not end a channel that is waiting for approval or has been accepted, except as section 8.4 says. A channel that has not said `hello` ends 10 minutes after its offer (section 10.2), or at once when the offer was replaced through the local API or after a sender was turned down.

A receiver that has no relay, or cannot reach it, still holds an offer. It makes a 2-character public half itself, at random. That code works only for senders that find it in `pc` through local discovery. When the receiver signs in to a relay again, it replaces the typed code.

A receiver MUST show the address of its relay next to the typed code, such as `contrail.sh` with `K7 4M9X`. When browsers would try `http` first, which they do for an IP address, a name ending in `.local` and any address with a port, it shows the scheme too, such as `https://192.168.1.5:8443`. The offer stays valid during a cast. The receiver shows it over the cast for 15 seconds after a key press or touch, or all the time if it is set to.

### 8.2 QR code

```
<relay origin>/c/<deviceId>?r=<relayHost>#k=<pairingSecret>
```

The relay origin is `https://<relayHost>`, or the relay host itself when that is a full origin. `pairingSecret` is `base64url` of the 16 bytes: 22 characters. `r` is the relay host (section 5.1), percent encoded where needed. A sender uses `r`, not the host in the link's own address. When `r` is missing it uses the link's origin. Unknown query and fragment parameters are ignored, and the fragment is parsed like a query string.

`a`, optional and repeatable, is a direct address of the receiver, as `<address>:<port>`.

An empty `r` (`?r=`) means that the receiver has no relay. The link's host is then `contrail.sh`, so that the app opens, and the receiver MUST include `a`. A sender connects only directly. The web sender says that this display needs the app, on the same network.

`contrail://c/<deviceId>?r=<relayHost>#k=<pairingSecret>` means the same as the `https` link. Apps register the scheme, and the web sender offers it as "Open in the app" on phones, for links that do not open the app by themselves: those of any other site than `contrail.sh`. `r` MUST be present in it.

The pre-shared key is

```
psk = HKDF-SHA256(ikm = pairing secret, salt = "contrail psk v1", info = "qr", length = 32)
```

A receiver answers an `hs.1` with `p` `qr` that does not decrypt with `bye` reason `bad_code`.

### 8.3 Typed code

**Alphabet.** 27 characters, `23456789ACDEFGHJKMNPQRTVWXY`. It has only one of each pair that people confuse. Before use, a sender upper-cases what was typed, drops spaces and dashes of any kind, and maps `B` to `8`, `S` to `5`, `Z` to `2` and `U` to `V`. `0`, `1`, `I`, `L` and `O` never appear in a code, and a sender SHOULD say so when someone types one.

**Halves.** The last 4 characters are the **secret half**. Everything before them is the **public half**, which is 2 to 12 characters. Codes are shown in two groups, public half first: `K7 4M9X`.

**Finding the receiver.** A sender looks for the public half among the `pc` values of the receivers it has discovered, and asks a relay (`GET /v1/pair/code/K7`): the relay that served the page for a web sender, and the one the person chose or the app's default elsewhere. It MUST NOT send the secret half, or the whole code, to anyone.

If the answers name more than one device, the sender MUST NOT choose by itself. It asks the person which one they mean, by name. It never tries one code on several receivers in turn. When the relay knows no such code, or the code turns out wrong, the sender names the relay it asked, and lets the person enter another code or another relay.

**PAKE.** The secret half goes into CPace, with the suite CPACE-RISTR255-SHA512 of [draft-irtf-cfrg-cpace-21](https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/21/), sections 7.2 and 8.3, in the initiator-responder setting (`transcript_ir`). That exact revision is part of this protocol. Libraries written for revisions before 19 give different results. The sender is the initiator.

| CPace input | Value |
| --- | --- |
| `PRS` | The secret half, 4 bytes of ASCII |
| `sid` | The channel ID `ch`, 16 bytes |
| `CI` | `cbor(["contrail cpace v1", senderId, receiverId, publicHalf])` |
| `ADa`, `ADb` | Empty. Each still adds its length byte to the transcript |

1. The sender picks a new random `ch` and sends `pake.a` with `y` (its share, 32 bytes) and `code` (the public half).
2. The receiver checks that `code` is the public half of its offer, and answers with `pake.b`, `y`. If it is not, it answers at once with `bye` reason `bad_code`.
3. Both work out the intermediate session key `ISK` (64 bytes) and

   ```
   psk = HKDF-SHA256(ikm = ISK, salt = "contrail psk v1", info = "code", length = 32)
   ```

4. The sender goes on with `hs.1` on the same `ch`. If it does not decrypt, the receiver answers with `bye` reason `bad_code`.

Both sides MUST abort when CPace says to: when a share does not decode or the shared point is the identity. The device that aborts drops the exchange without an answer.

**One typing, one `hs.1`.** An `hs.1` lets whoever is at the other end test one guess. A sender MUST send at most one `hs.1` with `p` `code` each time a person types a code. It uses the first `pake.b` it gets on that `ch` and ignores any other. If anything fails after that `hs.1`, a closed socket or a timeout included, it MUST show an error and ask for the code to be typed again. It MUST NOT retry by itself.

**One exchange, one `hs.1`.** The receiver runs at most 4 exchanges at once. It drops one that has no `hs.1` 10 seconds after `pake.b`. When a fifth `pake.a` comes, it drops the exchange that has waited longest and takes the new one. An exchange takes exactly one `hs.1`. Whether or not it decrypts, the receiver then erases its share and `ISK`. A `pake.a` for a `from` and `ch` already in use is ignored.

**Guess limits.** A **wrong guess** is an `hs.1` that follows a `pake.b` and does not decrypt. Nothing else is one: not a share that CPace rejects, not an `hs.1` with no exchange waiting (answered with `bad_code`, without trying to decrypt it), and not an exchange that is never finished, because `pake.b` alone tells an attacker nothing. The receiver:

- replaces the typed code after 5 wrong guesses at it
- keeps a **budget** of 10 guesses that refills by one every 15 minutes. Before it tries to decrypt an `hs.1` that follows `pake.b`, it takes one from the budget and stores the new value. If the `hs.1` decrypts, it puts the one back
- refuses `pake.a`, and such an `hs.1`, with `bye` reason `rate_limited` while the budget is empty, and hides the typed code, leaving the QR code
- slows the refill to one every 4 hours after 100 wrong guesses with no right one in between, until a sender gets a code right or someone resets it on the receiver

The budget and the count MUST survive a restart, and replacing the code MUST NOT reset them. QR pairing and paired devices are not affected.

**Why 4 characters.** The secret half has 27⁴ = 531,441 values, about 19 bits. A PAKE leaves only online guessing. The budget allows at most 96 guesses a day in the long run, so an attacker who never stops has at most a 1 in 5,500 chance a day of getting to the approval prompt of one receiver. With 3 characters it would be 1 in 200. A relay that tries to pose as the receiver gets one guess, 1 in 531,441, each time a person types a code, and the person sees an error every time it is wrong. These are the odds for one receiver. Someone who tries every receiver on a relay with 364 of them has about 1 chance in 15 a day of reaching the prompt of one, which is why relays limit `pake.a` by address, and why guest mode is opt-in.

The public half only has to be unique on one relay. 2 characters serve a relay with up to 364 receivers, so a self-hosted relay has 6-character codes. A relay with more goes to 7, and one with more than 9,841 goes to 8.

### 8.4 Approval

A handshake proves that the sender saw the code. Whether it may cast is the receiver's policy:

| Policy | New sender with a valid code | Paired sender |
| --- | --- | --- |
| `onscreen` (default) | The receiver asks | Accepted |
| `open` (guest mode) | Accepted as a guest | Accepted |
| `allowlist` | Refused | Accepted |

The receiver tells the sender with `pair.state` (section 10.3). There are two ways to ask:

- `screen`: the receiver shows a prompt that someone answers with a remote, keyboard, touch or the local API. It offers "always", "once" and "no".
- `number`: for displays that nobody can press a button on. The receiver shows a random 2-digit number, the person types it on the sender, and the sender sends it in `pair.answer`. The prompt can also be answered as if it were `screen`. A `pair.answer` that comes when no number is being asked for is answered with `ok` if the sender has been accepted, and with `not_supported` otherwise.

A receiver uses `screen` only once a key press or touch has reached it since it started, and `number` until then, unless it is set to one of them. That a remote or adapter is attached does not mean that its keys arrive. The receiver MAY send `pending` again with another `method` while the prompt is up, and the sender shows the latest one.

A sender is **turned down** when someone says no, when the prompt gets no answer for 60 seconds, or when the third wrong number is given. Wrong numbers are counted per pairing offer, across all prompts, channels and senders, and the count stays when the offer is replaced. When a sender is turned down, the receiver replaces the whole offer, and sends `pair.state` `denied`, reason `expired`, to every other sender that came in on the old offer and is still waiting. Without this, one photograph of the QR code would be good for any number of prompts.

The receiver shows one prompt at a time and answers other new senders with `pair.state` `pending`, without `method`, until it is their turn. A device with several channels gets one prompt, and the answer holds for all of them. When one prompt closes, the receiver ignores input for 1 second before it shows the next.

An accepted sender is either:

- **paired** (`remember` is `true`): the receiver stores its `idk`, `xpk` and name, and the sender stores the receiver's `idk`, `xpk`, name and relay host. From then on they connect with `ik` and no code.
- a **guest** (`remember` is `false`): both hold the other's keys only while the grant lasts. Storage shared by the processes of one app, or a browser tab's session storage, is fine for that. During the grant the guest opens further channels with `ik` like a paired device, without a prompt. The grant ends at once when someone ends the guest's session on the receiver or through the local API. Otherwise it ends after 10 minutes in which the guest owned no session, whoever else was casting. The receiver then sends `bye` reason `expired`.

Who decides: under `open`, new senders are always guests. A `screen` prompt says so by the button. Everywhere else the receiver's `remember` setting decides, which is `true` by default.

## 9. Channels

A channel is a Noise session (revision 34) between one sender and one receiver. The sender is always the initiator.

### 9.1 Handshakes

| `hs.1` field `p` | When | Noise protocol |
| --- | --- | --- |
| `qr` | First contact, scanned | `Noise_XXpsk0_25519_ChaChaPoly_SHA256`, psk from section 8.2 |
| `code` | First contact, typed | `Noise_XXpsk0_25519_ChaChaPoly_SHA256`, psk from section 8.3 |
| `ik` | Paired, or a guest whose grant is running | `Noise_IK_25519_ChaChaPoly_SHA256`, responder's `xpk` known |

The prologue is

```
cbor(["contrail noise v1", p, senderId, receiverId, ch])
```

which ties the handshake to the routing headers, so a relay cannot splice envelopes from one pair of devices or channel into another.

The body of every `hs.*` envelope is a CBOR map: `n` holds the Noise handshake message, and `hs.1` also has `p`. An `hs.1` with an unknown `p` is answered with `bye` reason `unsupported`.

The sender picks a new random 16-byte `ch` for every handshake. For `code`, it is the `ch` that the PAKE used.

### 9.2 Payloads

A device proves its identity in the encrypted payload of the handshake message that carries its static key. The payload is a CBOR map with `key` (`idk`) and `proof` (section 3). All other handshake payloads are empty (zero bytes).

| Handshake | `hs.1` | `hs.2` | `hs.3` |
| --- | --- | --- | --- |
| `qr`, `code` | empty | receiver's `key`, `proof` | sender's `key`, `proof` |
| `ik` | sender's `key`, `proof` | empty | not sent |

Whoever gets a payload MUST check that `proof` is a valid signature by `key` over the static key that Noise authenticated, and that the device ID of `key` is the `from` of the envelope. A device that has stored the peer's keys MUST also check that they are the same.

### 9.3 Order of checks

A receiver that gets an `ik` `hs.1` from a sender that is neither paired nor a guest whose grant is running answers with `bye` reason `unpaired`.

An `ik` `hs.1` can be replayed by a relay or by anyone who recorded it. The receiver MUST NOT act on it, show anything, or change stored state until it has decrypted a `msg` on that channel. Until then the channel is **half open**. The receiver drops a half-open channel after 10 seconds, keeps at most 8, and drops the oldest when another comes. They do not count towards the channel limit.

A handshake message that does not decrypt, or whose payload fails the checks of section 9.2, ends the handshake. The device drops it without an answer, except for an `hs.1` with `p` `code` or `qr`, which the receiver answers with `bad_code`.

An `hs.1` whose `from` and `ch` belong to a channel or handshake the receiver already has is ignored and changes nothing.

### 9.4 Transport messages

After the handshake, each side sends `msg` envelopes. `body` is the Noise ciphertext, and `seq` is the nonce: 0 for the first message in each direction, then one more each time. The associated data is empty, because everything in the envelope that matters is already bound: the IDs and `ch` through the prologue, and `seq` as the nonce.

A reader MUST keep the highest `seq` it has decrypted per channel and direction, and MUST drop anything not higher. Gaps are allowed, because an envelope can be lost when a socket drops. A message that does not decrypt is dropped, and it does not change the highest `seq`.

### 9.5 Sockets and channels

A channel belongs to two devices, not to a socket. It may move between sockets, and between a relay and a direct connection. A device sends on the socket that delivered the last `msg` that decrypted and passed the `seq` check. During a handshake it answers on the socket the handshake came in on. Nothing else, a `bye` envelope included, changes where a device sends.

**When a socket drops**, both sides keep the channel for 60 seconds. For a channel through a relay, the receiver takes the sender's socket as dropped when `relay.peer` says the sender is offline, or when its own socket comes back and the sender is not in `peers`.

**Messages may have been lost** in either direction. When the sender's socket is back, when `relay.peer` says the receiver is online again, or when the sender sees a gap in `seq`, the sender sends `hello` again on the same channel. The receiver answers it and repeats the opening of section 10.2 as things now stand. If there is no answer within 5 seconds, or the answer is a `bye` envelope with `unknown_channel`, the sender starts a new channel with `ik`. A receiver that restarts within 2 seconds is not announced, so a sender also sends `hello` when it has heard nothing for 15 seconds while something was playing, or for 5 seconds after its prompt must have run out. When the receiver's own socket is back, it sends its current `pair.state`, and `status` if accepted, on every channel it keeps.

A sender holds the receiver's `idk` and `xpk` from the moment the first handshake finishes, so it can try `ik` even if it never saw `accepted`. An answer of `unpaired` then means that it was not approved. If the sender has had no message from the receiver since that handshake, `unpaired` may also mean that `hs.3` was lost. A sender with a link MAY then start again with `qr`. One with a typed code reports an error.

**Several channels.** A receiver keeps at most 4 channels for each sender. When a fifth has decrypted its first `msg`, it closes the one it has not heard from for the longest time, leaving out one that carries a running mirror or file cast. While a device waits for approval, a newer channel from it takes over its place in the queue or its prompt. When the receiver is at its own limit, it drops the channel it has not heard from for the longest time, those not yet approved first, before it refuses anyone. A channel that is closed to make room gets the message `bye` with reason `done`, and its sender does not reconnect by itself.

### 9.6 Closing

The proper way to close a channel is the encrypted message `bye` (section 10).

An envelope of type `bye` has a CBOR map with `reason`, and sometimes `retryAfter` in seconds. It is not authenticated, so it is only a hint. A device MAY use it to stop waiting and to choose what to tell the user. It MUST NOT delete a pairing because of one. When a `bye` envelope comes from an address that was found by discovery, a sender that also has a relay tries that before it believes it, because anyone on the network can announce any device ID. A device that has an open channel and gets a `bye` envelope for it sends `hello` or `ping` once, and gives the channel up if there is no answer within 5 seconds. After `unknown_channel` it first waits 1 second, because a receiver answers at most once a second. A `bye` envelope is never answered with another.

| `reason` | Meaning |
| --- | --- |
| `unpaired` | The receiver does not know this sender's keys. Pair again |
| `unknown_channel` | The receiver has no such channel. Start a new one |
| `bad_code` | The code or link was wrong or has changed |
| `rate_limited` | Too many wrong codes. `retryAfter` says how long |
| `busy` | Too many channels at once |
| `unsupported` | No common handshake or version. `proto` lists the versions the device speaks |

A receiver answers a `msg` for a channel it does not know with `bye` reason `unknown_channel`. It sends at most one such answer per second per sender.

## 10. Messages

### 10.1 Shape

The plaintext of a `msg` is one CBOR map:

| Key | Type | Meaning |
| --- | --- | --- |
| `type` | text | Message type |
| `id` | uint, optional | Set when the writer wants an answer. Counts up per direction |
| `re` | uint, optional | The `id` this message answers |
| `body` | map | Fields of the message. Always present, may be empty |

A message with `id` is a **request**. The reader answers it exactly once: with the message named in the table below, with `ok`, or with `error`. The answer has `re` and is sent before the `status` that shows its effect. A request that gets no answer in 10 seconds has failed as far as the writer knows. It may still have worked, and `status` tells. When a socket is lost before the answer, a sender MAY send `play`, `pause`, `seek`, `volume`, `session.open`, `session.close`, and a `stop` that has a `sid`, once more on the next one: doing them twice is the same as once.

A reader MUST handle messages in the order of `seq`. Handling a message means starting it: a reader does not hold back later messages while a load or an `rtc.offer` is under way.

### 10.2 Opening

1. The sender sends `hello` with an `id`. The receiver answers with its own `hello`.
2. The receiver sends `pair.state`. For a paired sender, or a guest whose grant is running, that is `accepted` at once.
3. After `accepted`, the receiver sends `caps` and `status`. The sender sends `caps`.
4. The sender may now send requests.

A sender MAY finish the handshake and send `hello` later, when the person decides to cast. A web page that was opened from a link does that, so that the display asks nobody before anyone has pressed a button. The receiver keeps such a channel for as long as the pairing offer it came in on is current, and for 10 minutes after that. Then it sends `pair.state` `denied`, reason `expired`. Until `hello` it shows nothing for it.

A sender whose name has changed says `hello` again. The receiver uses the name and kind of the latest one. A prompt that is up keeps the name it has, so that nobody says yes to one name and lets in another.

A receiver whose name has changed says `hello` again too, without a `re`, to every sender that has said it. The sender shows and stores the new name.

Before `accepted` the receiver answers every request except `hello`, `pair.answer`, `ping` and `bye` with `error` code `not_approved`.

### 10.3 Table of messages

Direction: S is the sender, R the receiver. `?` marks an optional field.

| Type | Direction | Fields | Answer |
| --- | --- | --- | --- |
| `hello` | both | `name`, `kind`, `app`, `proto` | `hello`, from R |
| `pair.state` | R to S | `state`, `method`?, `remember`?, `reason`?, `timeout`? | |
| `pair.answer` | S to R | `number` | `ok` or `error` `wrong_number` |
| `pair.forget` | S to R | none | `ok` |
| `caps` | both | section 10.4 | |
| `session.open` | S to R | `sid`, `mode`, `takeover`?, `title`? | `ok` or `error` |
| `session.close` | both | `sid`, `reason` | `ok` when it has an `id` |
| `media.load` | S to R | `sid`, `url` or `file`, `mime`?, `title`?, `poster`?, `startAt`?, `paused`? | `ok` or `error` |
| `play`, `pause`, `stop` | S to R | `sid`? | `ok` or `error` |
| `seek` | S to R | `position`, `sid`? | `ok` or `error` |
| `volume` | S to R | `level`?, `muted`? | `ok` or `error` |
| `rtc.offer` | S to R | `sid`, `gen`, `sdp` | `rtc.answer` or `error` |
| `rtc.answer` | R to S | `sid`, `gen`, `sdp` | |
| `rtc.ice` | both | `sid`, `gen`, `candidate`, `mid`?, `mline`? | |
| `status` | R to S | section 10.5 | |
| `status.get` | S to R | none | `status` |
| `ping` | both | none | `ok` |
| `ok` | both | none | |
| `error` | both | `code`, `message`, `retryAfter`?, `owner`? | |
| `bye` | both | `reason` | |

**`hello`**. `kind` is one of `tv`, `display`, `phone`, `tablet`, `laptop`, `desktop`, `browser`, `other`, and only picks an icon. `app` is a name and version, such as `contrail-web/0.1.0`. `proto` lists the protocol versions the device speaks.

**`pair.state`**. `state` is `pending`, `accepted` or `denied`. With `pending`, `method` is `screen` or `number`, and `timeout` is how long the prompt stays up from now, in seconds. `method` is absent while the sender waits for its turn. With `accepted`, `remember` is always present and says whether to store the pairing. With `denied`, `reason` is `declined`, `timeout`, `policy`, `wrong_number` or `expired`, and the receiver closes the channel.

**`pair.answer`**. `number` is text, two digits.

**`pair.forget`** asks the receiver to delete the sender's pairing. The sender deletes its own side whatever the answer.

**`media.load`** has exactly one of `url` and `file`. Anything else is `bad_request`.

**`bye`** has the reasons `done`, `expired`, `shutdown` and `forgotten`. After sending it a device drops the channel.

### 10.4 `caps`

Only `modes` is always present. A missing list is empty, and a missing `volume` is `false`. A sender leaves out `mime`, `screen` and `volume`.

| Key | Type | Meaning |
| --- | --- | --- |
| `modes` | list of text | `url`, `mirror`, `file`. `file` means the data channel of section 13 |
| `video`? | list | What it can decode (receiver) or encode (sender) for mirroring, best first. Each is `codec` (`h264`, `h265`, `vp8`, `vp9`, `av1`), `width`, `height`, `fps` as maximums |
| `audio`? | list of text | For mirroring: `opus` |
| `mime`? | list of text | Types it can play in URL and file casts, such as `video/mp4`, `application/vnd.apple.mpegurl`, `image/png` |
| `screen`? | map | `width` and `height` in pixels |
| `volume`? | bool | Whether `volume` works |
| `features`? | list of text | Optional extras. None are defined in version 1 |

A receiver MUST list only what the device can play smoothly. A Raspberry Pi Zero 2 W lists `h264` at 1920 by 1080 and 30 frames a second, and nothing else.

Every receiver that lists `mirror` MUST list `h264`. A sender MUST be able to send `h264`, constrained baseline.

`caps` can be sent again when something changes. The new one replaces the old one.

### 10.5 `status`

The receiver sends `status` to every approved sender whenever anything in it changes, and at least every 10 seconds while something is playing. When changes follow each other quickly, it SHOULD send at most 4 a second, and MUST send the last one. This is how all senders stay in sync. A sender shows what `status` says, not what it last asked for.

| Key | Type | Meaning |
| --- | --- | --- |
| `rev` | uint | Goes up with every change. A sender ignores a `status` with a lower `rev` than the last one on the same channel |
| `state` | text | `idle`, `connecting`, `loading`, `playing`, `paused`, `buffering`, `ended`, `error` |
| `session`? | map | Absent when idle. `sid`, `mode`, `owner` (`id` and `name` of the sender that opened it) |
| `media`? | map | `title`?, `poster`?, `mime`?, `duration`?, `position`, `live`, `seekable` |
| `volume` | map | `level` and `muted` |
| `hidden`? | text | Present while a cast cannot be seen: `page` when a page from the local API covers it, `display_off` when the receiver knows that the display is off |
| `error`? | map | `code` and `message`, when `state` is `error` |

`position` was right when the message was sent. While `state` is `playing`, a sender adds the time since it got the message.

`status` leaves out the media URL, and has `poster` only for the session's owner. Either can hold a private token, and a sender should not have to fetch an address that another sender picked.

## 11. Sessions

A sender opens a session with `session.open` and a `sid` it makes up: 8 to 32 characters of `A`-`Z`, `a`-`z`, `0`-`9`, `-` and `_`, chosen at random. `mode` is `url`, `mirror` or `file`. A mode the receiver does not have is answered with `error` code `not_supported`.

A session belongs to the device that opened it, its **owner**, not to a channel. It outlives the channel, and any accepted channel of the owner can act for it.

**One at a time.** If another sender's session is running, the receiver answers `error` code `busy` with `owner`, the name of the sender who has it. The sender app asks the person whether to replace it, and repeats the request with `takeover` set to the `sid` of the session to replace, which it knows from `status`. If a different session has taken its place, the receiver answers `busy` again with the new owner. Otherwise it closes the old session with reason `replaced`. `takeover` is ignored when nothing is running. A new session from the same sender replaces its own old one without asking. A `session.open` whose `sid` is already the current session of the same sender is answered with `ok` and changes nothing.

**Then what.** For `url` and `file`, the sender sends `media.load`. It can send another later on the same `sid` to change what is playing. For `mirror`, it sends `rtc.offer`.

**Who may do what.** `media.load`, `rtc.offer`, `rtc.ice` and `session.close` are for the owner. The receiver checks `sid` first and answers `no_session` when it is not the current one. Then it answers a request from anyone else with `busy` and `owner`, and ignores an `rtc.ice` from anyone else.

Any approved sender can send `play`, `pause`, `seek`, `volume` and `stop`, as with a remote control. `sid`, when given, protects against acting on a session that has just been replaced: the answer is `no_session` when it is not the current one. `play`, `pause` and `seek` on a mirror are answered with `not_supported`.

**Loading.** The receiver answers `media.load` with `ok` as soon as it has accepted the request, without waiting for the network. `error` reports only what it knows without fetching. Everything found later is in `status`. `url` and `poster` MUST be `http` or `https`. A receiver MUST refuse other schemes with `bad_request`, and MUST NOT follow a redirect to one. `startAt` is a position in milliseconds, and `paused` loads without playing. A source that does not fit the session's mode is `bad_request`, and any `media.load` on a mirror is `not_supported`.

**States:**

| `state` | Meaning |
| --- | --- |
| `idle` | No session |
| `connecting` | The session is open and has no media yet, or its WebRTC connection is being made |
| `loading` | `media.load` was accepted and nothing is shown yet |
| `playing`, `paused` | As they say. A running mirror is `playing` |
| `buffering` | Playback stopped for lack of data and goes on by itself |
| `ended` | The media reached its end |
| `error` | It failed. `error` says how |

`play` and `pause` set a state. They are not toggles, and get `ok` when it is already so. `seek` does not change whether the media is paused. While `loading` or `buffering`, the receiver keeps the last `play` or `pause` and the last `seek`, and applies them when it can. With no media, or in `ended` or `error`, they get `no_session`.

A receiver that gets no `mime` tells an image from the end of the address or file name (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.bmp`), and names the type in `status`. A still image has no end. Its `state` is `playing`, `position` is 0, `live` and `seekable` are `false`, and `duration` is absent. `pause` is answered with `not_supported`.

**The end.** `ended` and `error` are still the session. A `media.load` from the owner carries it on under the same `sid`, and a `session.open` from anyone is accepted without `takeover`. A session ends when:

- someone sends `stop`, or the owner sends `session.close` with reason `done`
- it has been `ended` for 3 seconds
- it has been `error` for 10 seconds
- it times out: no `media.load` or `rtc.offer` came within 30 seconds of `session.open`, the media has been paused for 60 minutes, or one still image has been shown for 60 minutes
- another session replaces it, or someone ends it on the receiver or through the local API

A session fails, and goes to `error`, when the media cannot be fetched or decoded, when a `url` session has been `loading` or `buffering` for 30 seconds without receiving data (`load_failed`), or when the WebRTC connection of a mirror or file cast is not up 30 seconds after the `rtc.offer` or has been down for 15 seconds (`rtc_failed`). In a file cast the 30 seconds also start at `media.load`, in case no offer comes. The WebRTC connection counts here, not the channel.

When a session ends for any reason other than its owner's own request, the receiver sends `session.close` on every open channel of the owner, with `reason`: `ended`, `replaced`, `stopped`, `timeout`, `error` or `receiver`. Then `status` goes to `idle`, or to the new session. A sender whose `sid` is not in `status` treats its session as ended.

A URL cast goes on when the sender that started it leaves. Mirrors and file casts cannot.

**Pages from the local API** (`POST /v1/show`) cover a cast without ending it. `status` has `hidden` `page`. The receiver pauses media that is playing, and `status` says `paused`. Requests are answered as usual, and what they start is shown when the page goes. Then the receiver plays the media on if it was playing before the page, unless a `play` or `pause` came in the meantime. The last of those decides. Time under a page does not count towards the 60 minutes.

A receiver that can turn its display on does so for an approval prompt and for a new cast.

## 12. Mirroring

Mirroring is WebRTC. The sender makes the offer and only sends. The receiver answers and only receives.

1. Each side gets ICE servers from the relay with its own token (`POST /v1/turn`): the sender before the offer, the receiver before the answer. A device with no relay connection, or whose request fails or takes longer than 2 seconds, goes on with no ICE servers.
2. The sender creates a peer connection with BUNDLE and trickle ICE, and sends `rtc.offer` with `gen` `1`.
3. The receiver answers with `rtc.answer` with the same `gen`.
4. Both send candidates in `rtc.ice` as they find them. `candidate` is the candidate attribute without `a=`, as in `candidate:...`. An empty `candidate` means there are no more. The receiver sends `rtc.answer` and `rtc.ice` on the channel that brought the latest `rtc.offer`.

To renegotiate or restart ICE, the sender sends a new `rtc.offer` with `gen` one higher. It MUST first wait until the last one has been answered or has failed. Every offer after the first MUST restart ICE, with a new `ice-ufrag` and `ice-pwd`, so that both sides send all their candidates again under the new `gen`. Either side MAY use a new peer connection for a new `gen`, which shows as another DTLS fingerprint in the SDP. When a device sees another fingerprint from its peer, it makes a new peer connection too. The receiver answers an `rtc.offer` whose `gen` is not higher than the last one with `error` code `bad_request`. A device drops `rtc.ice` and `rtc.answer` with a lower `gen` than the current one. It keeps candidates that arrive before the description they belong to, also those with a higher `gen`, until it does.

The sender lists video codecs in the order it prefers among those in the receiver's `caps`. It MUST always include H.264, constrained baseline, packetisation mode 1. The receiver picks the first one it supports. Audio is Opus at 48 kHz.

The sender MUST keep within the `width`, `height` and `fps` the receiver listed for the codec in use.

ICE prefers host candidates, so on one network the video goes straight across it. Both sides MUST offer relayed candidates when the relay gave them a TURN server, and MUST NOT prefer them.

TURN credentials run out during a long cast. While the connection uses a relayed candidate, the sender gets new credentials when a quarter of `ttl` is left and restarts ICE with the next `gen`. A receiver with less than half of its own `ttl` left gets new credentials before it answers an offer.

A browser may hide its local addresses behind `.local` names. A receiver that cannot resolve one ignores that candidate and does not treat it as a failure: the browser can still reach the receiver's own address.

## 13. File casts

**Over HTTP.** When its channel to the receiver is a direct connection (section 6), a sender that can listen on a port serves the file over HTTP with range requests, on the local address of that connection, at a path with at least 128 random bits. It sends `media.load` with that `url` in a session with mode `url`, and stops serving when the session ends. Being in the same subnet is not enough, because many networks keep clients apart. If the receiver reports `load_failed` for such a URL and lists `file` in its `modes`, the sender goes on with the data channel before it tells the person that anything failed.

**Over a data channel.** Otherwise, and always from a browser, the sender opens a session with mode `file`, sends `rtc.offer` for a connection with one data channel, and sends `media.load` with `file` instead of `url`:

| Key | Type | Meaning |
| --- | --- | --- |
| `id` | uint | A number for this file, new for each `media.load` in the session |
| `name` | text | File name, to show |
| `size` | uint | Size in bytes |

`media.load` may arrive before the data channel is open. The receiver then waits for it.

The data channel has the label `contrail.file.1`, is reliable and ordered, and is opened by the sender. The receiver asks for the parts it needs, so that seeking works without sending the whole file:

- Receiver to sender: a CBOR map, `op` `read` with `id` (uint, never reused in a session), `file` (the file's `id`), `off` and `len` (bytes), or `op` `cancel` with `id`.
- Sender to receiver: 4 bytes of the read's `id`, big endian, then 1 byte of kind, then data. Kind `0` is data, `1` is the end of that read, `2` is an error, with a UTF-8 message as data. Data messages for one `id` are in order. One message is at most 16,384 bytes, header included.

`len` is at most 4 MiB. A receiver has at most 4 reads open. A sender keeps no more than 1 MiB waiting in the channel's send buffer. It answers each `read` from the file it names, with kind `2` if it no longer has it, and keeps the previous file until the new `media.load` has been answered with `ok`.

Nothing travels on the channel once the receiver has what it needs, such as a whole photo or enough of a film that is paused. **That silence is not a lost connection**, and neither side may take it for one. A receiver that wants to know whether the sender is still there asks for 1 byte at `off` = `size`. A read that starts at or after the end of the file is answered with kind `1` and no data, so this costs the sender nothing. The connection counts as down when a `read` stays unanswered.

When the sender makes another connection (section 12), it opens the channel again there, with the same files. What was asked for on the old one is not answered any more, and the receiver asks for it again.

## 14. Versions and compatibility

The protocol has one version number, in `v`, `proto` and the `v1` in paths. It changes only when old and new cannot talk. Everything else is added in place, under these rules:

- **Unknown fields** in any map MUST be ignored. A writer MUST NOT expect an old reader to act on a new field.
- **Unknown message types**: a request is answered with `error` code `unsupported`. Anything else is ignored.
- **Unknown envelope types** are ignored by devices and forwarded by relays.
- **Unknown values.** A codec, mode, feature or MIME type in a list is skipped. A request with an unknown `mode` is answered with `not_supported`. An unknown `mode` in `status` is shown as a cast without details, and an unknown `state` as `loading`. In `pair.state`, an unknown `state` or `method` is shown as waiting for approval. An unknown `kind` is `other`. An unknown `hidden` counts as hidden. An unknown `reason` or error `code` is a general failure, and `message` is shown.
- A field is never given a new meaning, a new type or a new unit. A field that is no longer needed keeps its name reserved.
- A new field that a reader has to understand to be correct is announced in `caps.features`, and used only when the peer lists it.

Relays do not look inside envelopes, so new messages never need a relay update.

A device that gets an envelope with a `v` it does not speak, other than a `bye`, answers with a version 1 `bye`, reason `unsupported`, with `proto`. The shape of `bye` envelopes and of the envelope map itself is fixed for all versions.

## 15. Errors

Codes are for programs. `message` is plain English for logs and as a last resort. Apps show their own wording.

| Code | Where | Meaning |
| --- | --- | --- |
| `bad_request` | all | The message is malformed |
| `unsupported` | channel | Unknown request type |
| `not_supported` | channel | Known, but not possible here, such as `seek` on a live stream |
| `not_approved` | channel | The sender has not been accepted yet |
| `busy` | channel | Someone else is casting |
| `no_session` | channel | The `sid` is not the current session, or nothing is playing |
| `wrong_number` | channel | Wrong approval number |
| `load_failed` | status | The media could not be fetched |
| `format` | channel, status | The media could not be decoded. In a channel, for a `mime` the receiver does not have |
| `drm` | status | The media is protected and cannot be cast |
| `rtc_failed` | channel, status | The media connection could not be made or was lost. In a channel, for an offer the receiver cannot answer |
| `internal` | all | Something else went wrong |
| `not_allowed` | relay | The device may not do this |
| `peer_offline` | relay | The addressee is not in the room |
| `unauthorized` | relay HTTP, local API | Missing, wrong or expired token |
| `not_found` | relay HTTP, local API | No such code, device, prompt or route |
| `rate_limited` | relay | Too many requests |

## 16. Limits and timers

| What | Value |
| --- | --- |
| Envelope | 65,536 bytes |
| Message plaintext | 65,000 bytes |
| Display name, title | 64 bytes, 256 bytes |
| URL | 8,192 bytes |
| Sign-in to a relay | 10 seconds |
| Keepalive | the relay's `ping`, 30 seconds by default |
| Handshake | 10 seconds per step |
| Request | 10 seconds |
| Approval prompt | 60 seconds |
| Channels per receiver | at least 16 |
| Channels per sender on one receiver | 4 |
| Half-open channels per receiver | 8, for 10 seconds each |
| Channel kept after its socket drops | 60 seconds |
| Pairing exchanges at once | 4 |
| Wrong guesses | 5 per code. Budget of 10, refilled by one every 15 minutes, or every 4 hours after 100 in a row |
| Wrong approval numbers | 3 per offer |
| Offer, with `rotateCode` on | 60 minutes |
| Guest without a session | 10 minutes |
| Relay token, TURN credential | 1 hour at most |
| Code registration | 10 minutes, renewed at half time |

A relay MUST NOT limit a client below these rates, and MUST limit each of them at no more than ten times the rate:

| Per | Rate |
| --- | --- |
| Client address (one IPv4 address or one IPv6 /64) | 60 socket opens a minute, 60 code lookups a minute, 60 `pake.a` an hour |
| Device | 30 new codes in 10 minutes, 10 TURN requests a minute |
| Socket of a sender | 50 envelopes a second, with bursts of 200 |
| Socket of a receiver | 250 envelopes a second, with bursts of 1,000 |

A room takes at least 64 sockets, and at least 8 from one sender. Sockets that have not signed in do not count. A relay MAY close the oldest of those with 4008, and a full room still admits its receiver. Over an HTTP limit, `/v1/ws` before the upgrade included, the answer is 429. Over a socket or envelope limit the relay closes with 4008. A full room MAY also take a sender from an address that has fewer sockets in it than another one, and close the oldest socket of the address that has most.

A relay MAY limit what one client address costs it altogether, but not below 500 open sockets, 150 new codes in 10 minutes and 500,000 envelopes an hour. The first two are answered with 429, and the third closes the socket with 4008.

## 17. Security notes

**What a relay learns**: device IDs, network addresses, when devices are online, who talks to whom, and the size and timing of envelopes. Not names, codes, URLs, SDP or anything else about a cast.

**What a bad relay can do**: refuse service, drop or delay envelopes, and send people who type a code to a receiver of its choice. It cannot read or change a channel, and it cannot pose as the receiver without guessing the secret half, one guess per typed code. With a scanned code it cannot at all.

**The web sender is code the relay serves.** Whoever runs the relay can change that page, and a changed page could read what is typed into it and what is cast from it. Native apps do not have this weakness. People who need to exclude the operator should use an app, or run their own relay.

**A typed code does not prove which receiver you reached.** Anyone who can read the code can pose as the receiver to a person typing it, if they are on the same network or run the relay. The QR code is not open to this, because the link holds the receiver's device ID.

**A pairing link is a password** for as long as the offer lasts. Receivers replace it after each session, every hour and after every refusal, and `onscreen` approval stands behind it.

**Typed codes can be switched off from afar.** Anyone who can reach a receiver can keep its budget empty with one wrong guess every 15 minutes. The QR code and paired devices keep working.

**Lost devices.** Pairings are removed on the receiver, by its owner, through the local API or the settings. There is no central revocation.

**Forward secrecy.** Every channel uses fresh ephemeral keys, so recorded traffic stays safe if a pairing code or a static key leaks later. The identity payload in an `ik` `hs.1` is the exception: someone who later gets the receiver's static key can read which device sent it.

**URL casts** make the receiver fetch an address of the sender's choice, on the receiver's network. Receivers send no cookies or credentials, accept only `http` and `https`, and only show what a media player can decode, so a sender learns little more than whether something loaded.
