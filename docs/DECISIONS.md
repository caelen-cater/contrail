# Decisions

One line of reasoning each. Newest section last. "Changed" marks something that differs from the first version of `ARCHITECTURE.md`.

## Protocol

- **Two layers of messages.** The envelope the relay sees has only generic types (`hs.1`, `msg`), and the real message type is inside the encryption, because a visible `media.load` would tell the relay what people do.
- **Changed: envelopes also carry `ch`, a channel ID.** Two browser tabs share one identity, and without it neither side could tell their conversations apart.
- **Changed: the socket is `/v1/ws?room=<receiver ID>`.** Cloudflare has to pick the receiver's Durable Object before it accepts a socket, and one room per receiver also stops senders from messaging strangers.
- **Device IDs are 20 characters (100 bits).** Short enough for a QR code, long enough that nobody can make a second key with the same ID.
- **Noise with SHA-256, not BLAKE2s.** Every platform has SHA-256 built in, Roku included.
- **`XXpsk0`, not `XXpsk3`.** A wrong code fails on the first message, so the receiver can count guesses and drop the channel at once.
- **CPace (draft 21), not SPAKE2.** It takes the channel ID and both device IDs as inputs, has official test vectors, and is in its final review to become an RFC. The revision is pinned because older ones give other results.
- **We implement CPace on `curve25519-dalek`.** The best known crate follows a 2020 draft and cannot talk to anything current. It is about 60 lines and checked against the official vectors.
- **Typed codes are 2 + 4 characters, 27 symbols.** Six characters on a self-hosted relay. The public half grows to 3 or 4 on a big relay, and the secret half stays at 4 because 3 would give an attacker 1 in 200 a day.
- **The receiver counts wrong guesses, not the relay.** The relay is the one party the code must be safe from.
- **Wrong guesses slow down for good after 100 in a row.** Changing the code must not reset the count (NIST SP 800-63B says the same).
- **A refused sender changes the whole code.** Otherwise one photo of the QR code gives endless prompts and endless tries at the approval number.
- **Changed: approval has a second form, a number typed on the sender.** Most displays on a Pi have nothing to press "Allow" with, and the default policy has to work out of the box.
- **Guests keep their keys for as long as the grant lasts.** Without that, a guest whose phone locks could not pause their own video.
- **Changed: codes also rotate every 60 minutes**, not only after a session, because a door display may go days without a cast.
- **No floats in the protocol.** Milliseconds and 0 to 100 are enough, and deterministic CBOR stays simple on every platform.
- **`media.load` is answered on acceptance.** Waiting for the media would make slow streams look like failures at the 10 second limit.
- **`status` leaves out the media URL, and the poster for everyone but the owner.** Both can hold private tokens.
- **Replacing a cast names the cast to replace.** Two people who both agreed to replace Alice should not replace each other.
- **The receiver's local API and its direct socket share port 27272.** One port to open and to find. It is unassigned at IANA.

## Relay

- **Relay tokens are signed, not stored.** Any Cloudflare worker can check one without waking the room.
- **`ping` and `pong` are text frames.** Cloudflare answers those without waking a hibernating room.
- **Lower and upper bounds for every rate limit.** "Rate limited" without numbers can't be tested, and a strict relay would break mirroring for a whole school behind one address.
- **coturn 4.19.2, not the distribution's 4.6.** Bugs that let clients around the address deny list were fixed as late as 4.16.

## Design

- **Archivo for text and B612 Mono for codes.** B612 was drawn for cockpit displays, so it reads well from far away and keeps its characters apart. Both are under the Open Font License.
- **`design/tokens.json` is the one tokens file**, and `design/tokens.css` is made from it, so that native apps can read the same source.
- **The receiver UI is plain modules with no framework or build step.** It has to start fast on a Raspberry Pi Zero 2 W.

## Project

- **Vault and repository name `contrail`, owner not decided.** There was no repository to push to, and creating one is the owner's call.
