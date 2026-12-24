# The hosted relay and the contrail.sh site

## Before you start

Contrail is an open source casting system. Anyone can put a screen, a video or a file on any display, on the same network or over the internet. The protocol, a shared Rust core, a self-hosted relay, a Linux receiver and a web sender exist and are tested. You add to that.

Read these first, in this order:

1. `README.md`: how to run what exists. Run it, so that you have seen a cast.
2. `docs/ARCHITECTURE.md`: the overview.
3. `spec/PROTOCOL.md`: the contract.
4. `docs/DECISIONS.md`: why things are the way they are.
5. `core/README.md`: the engine and its bindings.

6. `relay/core/`: the relay itself, written once against small interfaces. `relay/bun/`: the first adapter. Yours is the second. `relay/core/README.md` says what an adapter has to provide. A 90-line trial of it in workerd passed the conformance suite, so the interfaces fit.

## What to build

You own `relay/cloudflare/` and `site/`.

**1. The relay on Cloudflare: one Worker.** It serves everything: the API, the sockets, the web sender and the site. No second Worker and no Pages project.

- One Durable Object for each room, named after the receiver's device ID (`getByName(room)`), with hibernating WebSockets. Check the format of `room` and the rate limit in the Worker before the Durable Object is reached, because each request to one costs money.
- After hibernation the object remembers nothing. Everything about a socket goes into `serializeAttachment` (16 KB at most). Mark an attachment as "checking" before you await the signature check. One alarm for each object: always set it to the earliest thing that is due (sign-in deadline, presence, silence).
- `ping` and `pong` through `setWebSocketAutoResponse`. It also answers sockets that have not signed in, which the spec allows.
- Do not use `upgradeWebSocket` from Hono's Cloudflare adapter: it calls `accept()`, which prevents hibernation.
- The code registry is one SQLite Durable Object. KV is not atomic and up to a minute late.
- Rate limits: the binding as a first guard (it is approximate and counts per location), and the hard limits from section 16 in the Durable Objects.
- TURN from Cloudflare Realtime: `POST https://rtc.live.cloudflare.com/v1/turn/keys/<id>/credentials/generate-ice-servers`. It answers 201 and does not repeat the lifetime, so add `ttl` yourself. Never more than an hour. Cap what it may cost in a month. Over the cap, answer with an empty list, which every client handles.
- The Worker, its D1 or R2 bindings if you need any, and the Durable Object classes are named `contrail`. Use `routes` in `wrangler.toml`, not custom domains. The account may see more than one Cloudflare account, so set `account_id`.
- Serve `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` for the apps, from configuration.

**If Cloudflare cannot do something that the Bun relay does, the protocol is wrong.** Say so in a pull request to `spec/`. Do not work around it.

`relay/core/` is shared. You may change it in a pull request of its own when an interface does not fit, with the tests and the conformance suite passing on Bun.

**2. The site at contrail.sh.** The root of the relay is the page where people type a code, so the site must not be in their way: the code field comes first, and everything else is below it or behind a link. Pages for: what it is, get the apps, run your own relay, for developers (SDK and protocol, made from `spec/` and `sdk/js`), privacy (what a relay learns: section 17 of the protocol, in plain words), and status. Fast, no trackers, no cookie banner because there are no cookies. The same design language as the web sender and the receiver's home screens.

## Parts of the spec that apply

Section 5 in full, 16 (limits) and 17 (what a relay may know). `spec/openapi/relay.yaml`.

## How to test

```bash
bun spec/conformance/src/main.ts relay http://localhost:8787 --limits     # against wrangler dev
bun spec/conformance/src/main.ts relay https://<a preview address>        # against real Cloudflare
cd e2e && CONTRAIL_RELAY=https://<a preview address> bun src/run.ts       # real browsers and a real receiver, through your relay
```

Also test what the suite cannot see: that rooms really hibernate (the duration that is billed while idle is close to zero), that a deployment only makes clients reconnect, and what a busy day costs. Put the calculation in `relay/cloudflare/README.md`: 1,000 receivers online all day, 5,000 casts, 5 % of them through TURN.

## Done means

- The same conformance suite passes against the Bun relay and the Cloudflare relay, locally and deployed, in CI for the local one.
- The end-to-end test passes with a deployed relay between a sender and a receiver on different networks, once direct and once with only TURN allowed (`?ice=relay` on the web sender). Under 250 ms through TURN.
- A receiver stays connected for 24 hours, and its code works at the end.
- `contrail.sh` is only pointed at it when the owner says so. Until then use a `workers.dev` or a test route.
- A runbook: deploy, roll back, rotate secrets, what to do when TURN costs run away.

## Rules

- `spec/` and `core/` belong to everyone. If something is wrong or missing there, propose it in a pull request that touches nothing else, with the conformance suite passing.
- License everything Apache-2.0. Do not copy, link or bundle GPL, LGPL or AGPL code. MIT, BSD, ISC, MPL-2.0 and OFL are fine. Keep their notices.
- Colours, type and spacing come from `design/tokens.json`. The brand colours are not final, so generate your platform's constants from that file at build time and never type a colour by hand.
- Use our icon (`design/icons`) and our words ("Send to Contrail"). Never Google's cast icon, never the Chromecast name in our own UI.
- Words people see follow the web sender (`apps/web/src/words.ts`): what went wrong, then what to do next. "Relay", "peer", "pairing" and "session" never appear.
- Protected video (Netflix, Disney+) cannot be cast by anyone outside those deals. Say so in the UI instead of showing a black screen.
- Keep the relay host in settings. `contrail.sh` is the default and may not be live yet, so test against a local relay.
- No accounts and no sign-in.
- British spelling, no em dashes. Comments only where the code would surprise someone.
- Commit and push after every change that works.
- Only say something works if you ran it. List what you could not test, and how to check it.
- Do not touch `spec/`, `core/` or any app, and `relay/core/` only as described.
- Never put a secret in the repository or in a log. Codes, tokens and full addresses are never logged.
