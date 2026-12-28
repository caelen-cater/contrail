# Relay core

Everything about a relay that is the same on every host, written once. It uses only what browsers, Bun and Cloudflare Workers share, and `tsconfig.json` checks that. [`relay/bun`](../bun) is the adapter for self-hosting.

| File | What it holds |
| --- | --- |
| `relay.ts` | `Relay`: the HTTP API, the web sender's routes, and the checks before a WebSocket upgrade |
| `room.ts` | `Room`: sign-in, routing, presence and keepalive for one receiver and its senders |
| `host.ts` | What an adapter has to provide |
| `codes.ts` | `SqlCodes`: typed codes, on any SQLite |
| `tokens.ts`, `turn.ts`, `limiter.ts` | Signed tokens, credentials for coturn, rate limits in memory |
| `web.ts` | Cache and security headers of the web sender |
| `cbor.ts`, `envelope.ts`, `identity.ts`, `address.ts` | The encodings and checks of the protocol |

## Writing an adapter

`Relay.fetch` answers every request. When one is a good WebSocket upgrade, it calls back with an `Admission`: plain data that says which room it is for. The adapter opens the socket there and gives it to `Room.open`, then passes on what happens to it: `message`, `closed`, and `alarm` when the time given to `wakeBy` has come.

`SqlCodes.sweep` deletes the codes that are over, and says when the next one will be. Call it every few minutes, or when that time has come: nothing else does on a relay that nobody uses.

A `Room` keeps nothing that matters in memory, so it can be thrown away and made again between two calls. The tests do that after every single one.

With Durable Objects, each room is one object, all codes are in one object, and a third class counts the rate limits. A trial adapter of 90 lines passed the conformance suite in `workerd`. What it needed:

| Interface | Durable Objects |
| --- | --- |
| `Socket.attachment` | `serializeAttachment` and `deserializeAttachment` |
| `Socket.lastPing` | `setWebSocketAutoResponse("ping", "pong")` and `getWebSocketAutoResponseTimestamp` |
| `Socket.backlog` | `bufferedAmount`, which also counts on sockets of a room that has slept |
| `RoomHost.sockets` | `getWebSockets`, which gives closing sockets too. `Room` ignores those |
| `RoomHost.state` | `storage.kv`, because it has to be there at once |
| `RoomHost.wakeBy` | `setAlarm`, only if `getAlarm` has nothing earlier |
| `Clock.ticks` | `Date.now()`, because the object sleeps |
| `Sql` | `storage.sql.exec(...).toArray()` and `storage.transactionSync` |
| `CodeStore`, `RateLimiter` | Calls to the other objects. Both may answer with a promise |

A limiter that answers with a promise holds up only the socket that has to wait for it. The frames of that socket keep their order, and the ones it sent before it closed still arrive, so `message` and `closed` may give back a promise too. Keep the host awake until it is settled.

After `Room.closed`, call `close()` on the socket, without waiting for that promise. Without it, a device that hangs up waits seconds for an answer.

## Tests

```bash
bun run check && bun run test
```
