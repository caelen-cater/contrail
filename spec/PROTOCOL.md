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
- **Channel**: one encrypted conversation between one sender and one receiver.
- **Session**: one cast. A receiver has at most one session at a time, whatever the number of channels.

## 2. Conventions

**CBOR.** All binary structures are CBOR (RFC 8949) maps with text keys. Writers MUST use core deterministic encoding (RFC 8949, section 4.2.1): shortest integers, definite lengths, map keys sorted by their encoded bytes. Readers MUST accept any valid CBOR with definite lengths and MUST reject duplicate keys. Version 1 uses no floating point numbers and no tags.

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

A reader MUST ignore an envelope whose `type` it does not know, whose `to` is not its own ID, or whose `from` is not the peer the channel belongs to.

`seq` on a `msg` is the Noise nonce (section 9.4). On `pake.*` and `hs.*` it is `0`. On `relay.*` and `bye` it is a counter the writer picks, used only so that a `relay.error` can point at the envelope it is about.

The relay reads `v`, `from`, `to` and `type`, and nothing else. It forwards envelopes byte for byte.

## 5. Relay

A relay authenticates devices, tracks who is online, routes envelopes inside a room, resolves the public half of typed codes, hands out short-lived TURN credentials, and serves the web sender. It stores no messages.

### 5.1 Addresses

A relay is named by its **relay host**: `host` or `host:port`, lower case, with the port left out when it is 443. Clients use `https` and `wss`. If the host is `localhost`, `127.0.0.1` or `[::1]`, clients use `http` and `ws`.

A relay host MAY instead be given as a full origin (`http://192.168.1.5:8080`). Then the scheme is the one given. This is for development and for closed networks. It does not weaken the encryption between devices, but browsers will not share a screen from a plain HTTP page.

### 5.2 Socket

```
GET /v1/ws?room=<receiver device ID>     (WebSocket upgrade)
```

One socket belongs to one room. A receiver opens its own room and keeps it open. A sender opens the room of the receiver it wants to talk to, and opens one socket per receiver. The room is in the URL so that a relay can pick the right server for a room before it accepts the socket.

A relay MUST refuse a `room` that is not a well-formed device ID with status 400.

#### Signing in

1. The relay sends `relay.challenge`: `nonce` (32 random bytes), `host` (the relay host as the relay knows it), `time` (Unix milliseconds) and `proto` (list of protocol versions it speaks).
2. The device answers with `relay.auth`:

   | Key | Type | Meaning |
   | --- | --- | --- |
   | `key` | bytes, 32 | `idk` |
   | `role` | text | `receiver` or `sender` |
   | `host` | text | The relay host the device dialled |
   | `sig` | bytes, 64 | `Ed25519-Sign(identity private key, cbor(["contrail relay auth v1", host, room, role, nonce]))` |
   | `app` | text, optional | App name and version, for the operator's logs |

3. The relay checks that `host` is one of its own names, the signature, that `from` is the device ID of `key`, and that the role fits: a `receiver`'s device ID MUST equal the room, a `sender`'s MUST NOT. It then sends `relay.ready`:

   | Key | Type | Meaning |
   | --- | --- | --- |
   | `id` | text | The device ID the relay worked out |
   | `online` | bool | For a sender, whether the receiver is in the room. For a receiver, `true` |
   | `token` | text | Bearer token for the HTTP API (section 5.4) |
   | `expires` | uint | When the token expires, Unix milliseconds |
   | `ping` | uint | How often to send a keepalive, in seconds |

The signature covers the relay host so that one relay cannot replay a sign-in to another. A relay configured with no name of its own MAY accept the value of the request's `Host` header. That is for development only.

A socket that has not signed in within 10 seconds is closed with code 4003. Anything other than `relay.auth` before `relay.ready` closes the socket with 4000.

#### Routing

After `relay.ready` a device sends envelopes. For each one the relay checks that `from` is the device's own ID and that `to` is either `relay` or someone in the room it may talk to: a sender may only address the receiver, and the receiver may only address senders. Then it forwards the frame unchanged to every socket the addressee has in the room.

If the addressee is not in the room, the relay answers with `relay.error`, code `peer_offline`. If `from` or `to` is not allowed, the code is `not_allowed`. The relay MUST NOT queue or store the envelope.

A device MAY have several sockets in a room. Each sender socket gets every envelope addressed to that sender, and a device drops envelopes for channels it does not know. A receiver has one socket: when a second one signs in for the same receiver, the relay closes the first with code 4001.

#### Presence

`relay.peer` (`id`, `online`) tells senders when the receiver enters or leaves the room, and tells the receiver when a sender's first socket opens or its last socket closes.

A relay SHOULD wait 2 seconds after a receiver's socket drops before it says the receiver is offline, so that a brief reconnect does not show.

#### Tokens

A device sends `relay.token` with an empty map to get a fresh token. The relay answers with `relay.token` (`token`, `expires`).

#### Keepalive

A device sends the text frame `ping` at the interval given in `relay.ready`. The relay answers with the text frame `pong`. A device that gets no `pong` within 10 seconds reconnects. A relay closes sockets that have been silent for three intervals. These are the only text frames in the protocol. Any other text frame closes the socket with 4000.

#### Relay errors

`relay.error` holds `code`, `message` and, when it is about an envelope, `re`: a map with that envelope's `to`, `seq` and `ch`.

#### Close codes

| Code | Name | What the device does |
| --- | --- | --- |
| 1000, 1001 | normal, going away | Reconnect with back-off |
| 4000 | bad request | Do not retry unchanged. This is a bug |
| 4001 | replaced | Another receiver uses this identity. Wait at least 30 seconds before retrying |
| 4003 | sign-in failed | Do not retry unchanged. Check the clock-free causes: wrong relay host, wrong key |
| 4008 | too many requests | Wait at least 30 seconds |
| 4009 | envelope too large | Do not resend it |

Back-off starts at 500 ms, doubles up to 30 seconds, and has 50% random jitter.

### 5.3 HTTP API

```
GET  /v1/ws                     device socket
POST /v1/pair/code              a receiver registers the public half of a code
GET  /v1/pair/code/:code        resolve it to a device ID
POST /v1/turn                   short-lived TURN credentials
GET  /c/:deviceId               web sender
GET  /.well-known/contrail      relay version and capabilities
```

Bodies are JSON. The full definition is in [`openapi/relay.yaml`](openapi/relay.yaml). Errors are `{ "error": { "code": "...", "message": "..." } }` with the codes in section 15. Status 429 carries `Retry-After`. All `/v1` and `/.well-known` routes allow cross-origin requests from any origin, without credentials.

**`POST /v1/pair/code`** needs a receiver's token. The body is `{}` for a new code, or `{ "renew": "K7" }` to keep one. The answer is `{ "code": "K7", "ttl": 600 }`, `ttl` in seconds. A device has at most one code. Asking for a new one releases the old one. Renewing a code that has expired and gone to someone else returns a different code, so the receiver MUST use the code in the answer.

The relay picks the code, because only it knows which ones are free. It picks at random among the free codes of the shortest length that is less than half full, starting at 2 characters. It SHOULD NOT hand a released code to another device for 10 minutes.

**`GET /v1/pair/code/:code`** needs no token. It answers `{ "deviceId": "..." }`, or 404. It is rate limited by client address.

**`POST /v1/turn`** needs any token. It answers `{ "iceServers": [...], "ttl": 3600 }`. `iceServers` has the shape of WebRTC's `RTCIceServer` list and may be empty. Credentials last at most one hour and MUST NOT be derived from anything secret the device holds.

**`GET /c/:deviceId`** serves the web sender for any well-formed device ID, whether or not the device exists. `GET /` serves the same page, ready for a typed code.

**`GET /.well-known/contrail`** answers

```json
{
  "software": "contrail-relay-bun/0.1.0",
  "protocol": [1],
  "host": "contrail.sh",
  "features": ["pair-code", "turn", "web"],
  "maxEnvelope": 65536
}
```

### 5.4 Tokens

A token is opaque to devices. It stands for one device ID, one role and one room, and lasts at most one hour. It is sent as `Authorization: Bearer <token>`.

## 6. Direct connections

A receiver listens for WebSockets on the local network, on the port it advertises (section 7):

```
ws://<address>:<port>/v1/ws
```

There is no relay in between, so there are no `relay.*` envelopes. The sender starts with `pake.a` or `hs.1` straight away. Everything else, keepalives included, is the same. `ping` is sent every 30 seconds.

The channel's encryption does not depend on the transport, so a plain `ws` connection is as safe as one through a relay.

A sender that can reach a receiver both ways SHOULD try the direct address first and start the relay connection 300 ms later, keep whichever finishes its handshake first, and drop the other.

A browser page served over HTTPS cannot open these sockets, so web senders always use the relay for control messages.

## 7. Discovery

Receivers advertise the DNS-SD service type `_contrail._tcp` in `local.` over multicast DNS. The port is the direct WebSocket port. The instance name is the display name. The TXT record holds:

| Key | Example | Meaning |
| --- | --- | --- |
| `v` | `1` | Protocol versions, comma separated |
| `id` | `mfrggzdfmztwq2lknnwg` | Device ID |
| `n` | `Kitchen TV` | Display name |
| `fp` | 43 characters | Key fingerprint |
| `c` | `url,mirror,file` | Modes the receiver supports |
| `r` | `contrail.sh` | Home relay host. Absent when it has none |
| `pc` | `K7` | Public half of the current code. Absent when typed codes are off |

Readers MUST ignore unknown keys. Nothing in a TXT record is trusted: a sender that has paired with `id` checks the keys in the handshake, and a sender that has not pairs first.

Discovery is a convenience. A sender MUST work on a network that blocks multicast, through the QR code or the typed code.

## 8. Pairing

Pairing turns something a person can see on the receiver into a shared key, and uses that key to authenticate the first Noise handshake.

### 8.1 What the receiver shows

The receiver holds one **pairing offer** at a time:

- a **pairing secret**: 16 random bytes, for the QR code
- a **typed code**: a public half from the relay and a secret half made on the device

Both halves of the offer change together. The receiver replaces the offer:

- when it starts
- after 5 wrong guesses at the typed code
- after a session ends, if the `rotateCode` policy is on (the default)
- when asked to through the local API

A pairing that is under way when the offer changes, and that started from the previous offer, MAY still finish for 30 seconds, unless the offer was replaced because of wrong guesses.

### 8.2 QR code

```
https://<relay>/c/<deviceId>?r=<relayHost>#k=<pairingSecret>
```

`pairingSecret` is `base64url` of the 16 bytes: 22 characters. `r` is the relay host (section 5.1), percent encoded where needed. A sender uses `r`, not the host in the link's own address. When `r` is missing it uses the link's host. Unknown query and fragment parameters are ignored, and the fragment is parsed like a query string.

The pre-shared key is

```
psk = HKDF-SHA256(ikm = pairing secret, salt = "contrail psk v1", info = "qr", length = 32)
```

### 8.3 Typed code

**Alphabet.** 27 characters, `23456789ACDEFGHJKMNPQRTVWXY`. It has only one of each pair that people confuse. Before use, a sender upper-cases what was typed, drops spaces and dashes, and maps `B` to `8`, `S` to `5`, `Z` to `2` and `U` to `V`. `0`, `1`, `I`, `L` and `O` never appear in a code, and a sender SHOULD say so when someone types one.

**Halves.** The last 4 characters are the **secret half**. Everything before them is the **public half**, which is 2 characters or more. Codes are shown in two groups, public half first: `K7 4M9X`.

A sender finds the receiver by asking its relay for the public half only (`GET /v1/pair/code/K7`), or by matching `pc` from local discovery. It MUST NOT send the secret half, or the whole code, to anyone.

**PAKE.** The secret half goes into CPace, with the ciphersuite CPACE-RISTR255-SHA512 from [draft-irtf-cfrg-cpace](https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/), in the initiator-responder setting. The sender is the initiator.

| CPace input | Value |
| --- | --- |
| `PRS` | The secret half, 4 bytes of ASCII |
| `sid` | The channel ID `ch`, 16 bytes |
| `CI` | `cbor(["contrail cpace v1", senderId, receiverId, publicHalf])` |
| `ADa`, `ADb` | Empty |

1. The sender picks a new random `ch` and sends `pake.a` with `y` (its share, 32 bytes) and `code` (the public half).
2. The receiver checks that `code` is the public half of its offer and answers with `pake.b`, `y`.
3. Both work out the intermediate session key `ISK` (64 bytes) and

   ```
   psk = HKDF-SHA256(ikm = ISK, salt = "contrail psk v1", info = "code", length = 32)
   ```

4. The sender goes on with `hs.1` on the same `ch`.

Both sides MUST abort when CPace says to: when a share does not decode or the shared point is the identity.

**Guess limits.** One run of the exchange tests exactly one guess, and it is the receiver that counts. A **wrong guess** is an `hs.1` that follows `pake.b` and does not decrypt. The receiver:

- replaces the offer after 5 wrong guesses at one code
- keeps a budget of 10 wrong guesses that refills by one every 15 minutes, and refuses typed codes with `bye` reason `rate_limited` while it is empty. The budget MUST survive a restart
- runs at most 4 exchanges at once and drops one that makes no progress for 30 seconds

QR pairing and paired devices keep working while typed codes are refused.

**Why 4 characters.** The secret half has 27⁴ = 531,441 values, about 19 bits. A PAKE leaves only online guessing. The budget allows at most 96 guesses a day in the long run, so an attacker who never stops has about a 1 in 5,500 chance per day of getting to the approval prompt of one receiver. With 3 characters it would be 1 in 200, which is not good enough for guest mode. A relay that tries to pose as the receiver gets one guess, 1 in 531,441, each time a person types a code, and the person sees an error every time it is wrong. The public half needs only to be unique on one relay: 2 characters serve a relay with up to 364 receivers, so a self-hosted relay has 6-character codes. A relay with more goes to 7, and one with more than 9,841 goes to 8.

### 8.4 Approval

A handshake proves that the sender saw the code. Whether it may cast is the receiver's policy:

| Policy | New sender with a valid code | Paired sender |
| --- | --- | --- |
| `onscreen` (default) | The receiver asks | Accepted |
| `open` (guest mode) | Accepted as a guest | Accepted |
| `allowlist` | Refused | Accepted |

The receiver tells the sender with `pair.state` (section 10.3). There are two ways to ask:

- `screen`: the receiver shows a prompt that someone answers with a remote, keyboard, touch or the local API.
- `number`: for displays that nobody can press a button on. The receiver shows a 2-digit number, the person types it on the sender, and the sender sends it in `pair.answer`. Three wrong numbers mean no.

A prompt that gets no answer for 60 seconds counts as no. The receiver shows one prompt at a time and answers other new senders with `pair.state` `pending` until it is their turn.

A sender that is accepted with `remember` set is **paired**: the receiver stores its `idk`, `xpk` and name, and the sender stores the receiver's `idk`, `xpk`, name and relay host. From then on they connect with `Noise_IK` and no code.

A **guest** is accepted without `remember`. Neither side stores the other's keys. The grant ends when the guest's session ends, or after 10 minutes without a session, and the receiver then sends `bye` with reason `expired`.

## 9. Channels

A channel is a Noise session (revision 34) between one sender and one receiver. The sender is always the initiator.

### 9.1 Handshakes

| `hs.1` field `p` | When | Noise protocol |
| --- | --- | --- |
| `qr` | First contact, scanned | `Noise_XXpsk0_25519_ChaChaPoly_SHA256`, psk from section 8.2 |
| `code` | First contact, typed | `Noise_XXpsk0_25519_ChaChaPoly_SHA256`, psk from section 8.3 |
| `ik` | Paired | `Noise_IK_25519_ChaChaPoly_SHA256`, responder's `xpk` known |

The prologue is

```
cbor(["contrail noise v1", p, senderId, receiverId, ch])
```

which ties the handshake to the routing headers, so a relay cannot splice envelopes from one pair of devices or channel into another.

The body of every `hs.*` envelope is a CBOR map: `n` holds the Noise handshake message, and `hs.1` also has `p`. An `hs.1` with an unknown `p` is answered with `bye` reason `unsupported`.

The sender picks a new random 16-byte `ch` for every handshake. For `code`, it is the `ch` that the PAKE used.

### 9.2 Payloads

A device proves its identity in the encrypted payload of the handshake message that carries its static key. The payload is a CBOR map with `key` (`idk`) and `proof` (section 3). All other handshake payloads are empty.

| Handshake | `hs.1` | `hs.2` | `hs.3` |
| --- | --- | --- | --- |
| `qr`, `code` | empty | receiver's `key`, `proof` | sender's `key`, `proof` |
| `ik` | sender's `key`, `proof` | empty | not sent |

Whoever gets a payload MUST check that `proof` is a valid signature by `key` over the static key that Noise authenticated, and that the device ID of `key` is the `from` of the envelope. A paired device MUST also check that `key` and the static key are the ones it stored.

### 9.3 Order of checks

A receiver that gets `hs.1` with `ik` from a sender it has not stored answers with `bye` reason `unpaired`.

An `ik` `hs.1` can be replayed by a relay. The receiver MUST NOT act on it, show anything, or change stored state until it has decrypted a `msg` on that channel.

### 9.4 Transport messages

After the handshake, each side sends `msg` envelopes. `body` is the Noise ciphertext, and `seq` is the nonce: 0 for the first message in each direction, then one more each time. The associated data is empty, because everything in the envelope that matters is already bound: the IDs and `ch` through the prologue, and `seq` as the nonce.

A reader MUST keep the highest `seq` it has decrypted per channel and direction, and MUST drop anything not higher. Gaps are allowed, because an envelope can be lost when a socket drops. A message that does not decrypt is dropped, and it does not change the highest `seq`.

### 9.5 Reconnecting

A channel is not tied to a socket. When a socket drops, both sides keep the channel for 60 seconds. After reconnecting, the sender sends `status.get`, and carries on if it gets an answer within 5 seconds. Otherwise it starts a new channel with `ik`.

### 9.6 Closing

The proper way to close a channel is the encrypted message `bye` (section 10).

An envelope of type `bye` has a CBOR map with `reason`, and sometimes `retryAfter` in seconds. It is not authenticated, so it is only a hint. A device MAY use it to stop waiting and to choose what to tell the user. It MUST NOT delete a pairing because of one. A device that has an open channel and gets a `bye` envelope for it checks with `status.get` or `ping` before giving the channel up.

| `reason` | Meaning |
| --- | --- |
| `unpaired` | The receiver does not know this sender's keys. Pair again |
| `unknown_channel` | The receiver has no such channel. Start a new one |
| `bad_code` | The code or link was wrong or has changed |
| `rate_limited` | Too many wrong codes. `retryAfter` says how long |
| `busy` | Too many channels or pairings at once |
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

A message with `id` is a **request**. The reader answers it exactly once: with the message named in the tables below, with `ok`, or with `error`. A request that gets no answer in 10 seconds has failed.

A reader MUST handle messages in the order of `seq`.

### 10.2 Opening

1. The sender sends `hello`. The receiver answers with its own `hello`.
2. The receiver sends `pair.state`. For a paired sender that is `accepted` at once.
3. After `accepted`, the receiver sends `caps` and `status`. The sender sends `caps`.
4. The sender may now send requests.

Before `accepted` the receiver answers every request except `hello`, `pair.answer`, `ping` and `bye` with `error` code `not_approved`.

### 10.3 Table of messages

Direction: S is the sender, R the receiver.

| Type | Direction | Fields | Answer |
| --- | --- | --- | --- |
| `hello` | both | `name`, `kind`, `app`, `proto` | |
| `pair.state` | R to S | `state`, `method`?, `remember`?, `reason`?, `timeout`? | |
| `pair.answer` | S to R | `number` | `ok` or `error` `wrong_number` |
| `pair.forget` | S to R | none | `ok` |
| `caps` | both | section 10.4 | |
| `session.open` | S to R | `sid`, `mode`, `takeover`?, `title`? | `ok` or `error` `busy` |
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

**`hello`**. `kind` is one of `tv`, `display`, `phone`, `tablet`, `laptop`, `desktop`, `browser`, `other`, and only picks an icon. `proto` lists the protocol versions the device speaks.

**`pair.state`**. `state` is `pending`, `accepted` or `denied`. With `pending`, `method` is `screen` or `number`, and `timeout` is how long the prompt stays up, in seconds. `method` is absent while the sender waits for its turn. With `accepted`, `remember` says whether to store the pairing. With `denied`, `reason` is `declined`, `timeout`, `policy`, `wrong_number` or `expired`, and the receiver closes the channel.

**`pair.forget`** asks the receiver to delete the sender's pairing. The sender deletes its own side whatever the answer.

**`bye`** has the reasons `done`, `expired`, `shutdown` and `forgotten`. After sending it a device drops the channel.

### 10.4 `caps`

| Key | Type | Meaning |
| --- | --- | --- |
| `modes` | list of text | `url`, `mirror`, `file` |
| `video` | list | What it can decode (receiver) or encode (sender) for mirroring, best first. Each is `codec` (`h264`, `h265`, `vp8`, `vp9`, `av1`), `width`, `height`, `fps` as maximums |
| `audio` | list of text | For mirroring: `opus` |
| `mime` | list of text | Types it can play in URL and file casts, such as `video/mp4`, `application/vnd.apple.mpegurl`, `image/png` |
| `screen` | map | `width` and `height` in pixels |
| `volume` | bool | Whether `volume` works |
| `features` | list of text | Optional extras. None are defined in version 1 |

A receiver MUST list only what the device can play smoothly. A Raspberry Pi Zero 2 W lists `h264` at 1920 by 1080 and 30 frames a second, and nothing else.

Every receiver that lists `mirror` MUST list `h264`. A sender MUST be able to send `h264`, constrained baseline.

`caps` can be sent again when something changes. The new one replaces the old one.

### 10.5 `status`

The receiver sends `status` to every approved sender whenever anything in it changes, and at least every 10 seconds while something is playing. This is how all senders stay in sync. A sender shows what `status` says, not what it last asked for.

| Key | Type | Meaning |
| --- | --- | --- |
| `rev` | uint | Goes up with every change. A sender ignores a `status` with a lower `rev` than the last one on the same channel |
| `state` | text | `idle`, `connecting`, `loading`, `playing`, `paused`, `buffering`, `ended`, `error` |
| `session` | map, absent when idle | `sid`, `mode`, `owner` (`id` and `name` of the sender that opened it) |
| `media` | map, optional | `title`?, `poster`?, `mime`?, `duration`?, `position`, `live`, `seekable` |
| `volume` | map | `level` and `muted` |
| `error` | map, optional | `code` and `message`, when `state` is `error` |

`position` was right when the message was sent. While `state` is `playing`, a sender adds the time since it got the message.

`status` leaves out the media URL, because it can hold a private token and the other senders have no need for it.

## 11. Sessions

A sender opens a session with `session.open` and a `sid` it makes up: 8 to 32 characters of `A`-`Z`, `a`-`z`, `0`-`9`, `-` and `_`, chosen at random. `mode` is `url`, `mirror` or `file`.

If another sender's session is running, the receiver answers `error` code `busy` with `owner`, the name of the sender who has it. The sender app asks the person whether to replace it, and repeats the request with `takeover` set to `true`. The receiver then closes the old session with reason `replaced`. A new session from the same sender replaces its own old one without asking.

After `session.open`:

- `url` and `file`: the sender sends `media.load`. It can send another `media.load` later on the same `sid` to change what is playing.
- `mirror`: the sender sends `rtc.offer`.

Any approved sender can send `play`, `pause`, `seek`, `volume` and `stop`, as with a remote control. `sid`, when given, protects against acting on a session that has just been replaced: the receiver answers `error` code `no_session` when it is not the current one. `play`, `pause` and `seek` on a mirror are answered with `error` code `not_supported`.

`media.load` takes `http` and `https` URLs. A receiver MUST refuse other schemes, including after a redirect. `startAt` is a position in milliseconds, and `paused` loads without playing.

A session ends when:

- someone sends `stop`, or the owner sends `session.close`
- the media reaches its end. `status` says `ended`, and the receiver goes home after 3 seconds unless another `media.load` comes
- it fails. `status` says `error`, and the receiver goes home after 10 seconds
- it times out: a session with no `media.load` or `rtc.offer` for 30 seconds, a mirror or file cast whose connection has been down for 15 seconds, or media paused for 60 minutes
- another session replaces it, or the local API ends it

When it ends for any reason other than its owner's own request, the receiver sends the owner `session.close` with `reason`: `ended`, `replaced`, `stopped`, `timeout`, `error` or `receiver`. Then `status` goes to `idle`.

A URL cast goes on when the sender that started it leaves. Mirrors and file casts cannot.

## 12. Mirroring

Mirroring is WebRTC. The sender makes the offer and only sends. The receiver answers and only receives.

1. The sender gets ICE servers from the relay (`POST /v1/turn`), creates a peer connection with BUNDLE and trickle ICE, and sends `rtc.offer` with `gen` set to `1`.
2. The receiver answers with `rtc.answer` with the same `gen`.
3. Both send candidates in `rtc.ice` as they find them. `candidate` is the candidate attribute without `a=`, as in `candidate:...`. An empty `candidate` means there are no more.

To renegotiate or restart ICE, the sender sends a new `rtc.offer` with `gen` one higher. A device drops `rtc.ice` and `rtc.answer` whose `gen` is not the current one. Candidates that arrive before the description they belong to are kept until it does.

The sender lists video codecs in the order it prefers among those in the receiver's `caps`. It MUST always include H.264, constrained baseline, packetisation mode 1. The receiver picks the first one it supports. Audio is Opus at 48 kHz.

The sender MUST keep within the `width`, `height` and `fps` the receiver listed for the codec in use.

ICE prefers host candidates, so on one network the video goes straight across it. Both sides MUST offer relayed candidates when the relay gave them a TURN server, and MUST NOT prefer them.

A browser may hide its local addresses behind `.local` names. A receiver that cannot resolve one ignores that candidate and does not treat it as a failure: the browser can still reach the receiver's own address.

## 13. File casts

**On one network**, a sender that can listen on a port serves the file over HTTP with range requests, at an address with at least 128 random bits in its path, and sends `media.load` with that `url` in a session with mode `url`. It stops serving when the session ends.

**Otherwise**, including from every browser, the file goes over a WebRTC data channel. The sender opens a session with mode `file`, sends `rtc.offer` for a connection with one data channel, and then `media.load` with `file` instead of `url`:

| Key | Type | Meaning |
| --- | --- | --- |
| `name` | text | File name, to show |
| `size` | uint | Size in bytes |

The data channel has the label `contrail.file.1`, is reliable and ordered, and is opened by the sender. The receiver asks for the parts it needs, so that seeking works without sending the whole file:

- Receiver to sender: a CBOR map, `op` `read` with `id` (uint), `off` and `len` (bytes), or `op` `cancel` with `id`.
- Sender to receiver: 4 bytes of `id`, big endian, then 1 byte of kind, then data. Kind `0` is data, `1` is the end of that read, `2` is an error, with a UTF-8 message as data. Data messages for one `id` are in order. One message is at most 16,384 bytes, header included.

`len` is at most 4 MiB. A receiver has at most 4 reads open. A sender keeps no more than 1 MiB waiting in the channel's send buffer.

## 14. Versions and compatibility

The protocol has one version number, in `v`, `proto` and the `v1` in paths. It changes only when old and new cannot talk. Everything else is added in place, under these rules:

- **Unknown fields** in any map MUST be ignored. A writer MUST NOT expect an old reader to act on a new field.
- **Unknown message types**: a request is answered with `error` code `unsupported`. Anything else is ignored.
- **Unknown envelope types** are ignored.
- **Unknown values** in a list (a codec, mode, feature, handshake) are skipped. An unknown `state` in `status` is shown as `loading`. An unknown `state` in `pair.state` is treated as `pending`. An unknown `kind` is `other`. An unknown `reason` or error `code` is a general failure, and `message` is shown.
- A field is never given a new meaning, a new type or a new unit. A field that is no longer needed keeps its name reserved.
- A new field that a reader has to understand to be correct is announced in `caps.features`, and used only when the peer lists it.

Relays do not look inside envelopes, so new messages never need a relay update.

A device that gets an envelope with a `v` it does not speak answers with a version 1 `bye`, reason `unsupported`, with `proto`. The shape of `bye` envelopes and of the envelope map itself is fixed for all versions.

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
| `load_failed` | channel, status | The media could not be fetched |
| `format` | channel, status | The media could not be decoded |
| `drm` | channel, status | The media is protected and cannot be cast |
| `rtc_failed` | channel, status | The media connection could not be made or was lost |
| `internal` | all | Something else went wrong |
| `not_allowed` | relay | The device may not do this |
| `peer_offline` | relay | The addressee is not in the room |
| `unauthorized` | relay HTTP | Missing, wrong or expired token |
| `not_found` | relay HTTP | No such code |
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
| Channels per receiver | at least 16. Beyond its limit it answers `bye` reason `busy` |
| Channel kept after its socket drops | 60 seconds |
| Pairing exchanges at once | 4 |
| Wrong guesses | 5 per code, budget of 10 refilled by one every 15 minutes |
| Relay token, TURN credential | 1 hour at most |
| Code registration | 10 minutes, renewed at half time |

## 17. Security notes

**What a relay learns**: device IDs, network addresses, when devices are online, who talks to whom, and the size and timing of envelopes. Not names, codes, URLs, SDP or anything else about a cast.

**What a bad relay can do**: refuse service, drop or delay envelopes, and send people who type a code to a receiver of its choice. It cannot read or change a channel, and it cannot pose as the receiver without guessing the secret half, one guess per typed code. With a scanned code it cannot at all.

**The web sender is code the relay serves.** Whoever runs the relay can change that page, and a changed page could read what is typed into it and what is cast from it. Native apps do not have this weakness. People who need to exclude the operator should use an app, or run their own relay.

**A pairing link is a password** for as long as the offer lasts. Receivers replace it after each session by default, and `onscreen` approval stands behind it.

**Lost devices.** Pairings are removed on the receiver, by its owner, through the local API or the settings. There is no central revocation.

**Forward secrecy.** Every channel uses fresh ephemeral keys, so recorded traffic stays safe if a pairing code or a static key leaks later. The identity payload in an `ik` `hs.1` is the exception: someone who later gets the receiver's static key can read which device sent it.

**URL casts** make the receiver fetch an address of the sender's choice, on the receiver's network. Receivers send no cookies or credentials, accept only `http` and `https`, and only show what a media player can decode, so a sender learns little more than whether something loaded.
