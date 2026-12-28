# Contrail relay on Cloudflare

The hosted relay: one Worker called `contrail` that answers for everything. It is the API, the sockets, the web sender and the site. The rules it follows are in [`spec/PROTOCOL.md`](../../spec/PROTOCOL.md), section 5, and the part that is the same on every host is in [`relay/core`](../core). To run a relay on your own machine, use [`relay/bun`](../bun).

| Part | What it does |
| --- | --- |
| `src/worker.ts` | Takes every request that is not for a file, and passes it to the relay core |
| `src/room.ts` | `ContrailRoom`: one Durable Object for each display, named after its device ID, with hibernating sockets |
| `src/registry.ts` | `ContrailRegistry`: one object in all, for the codes and for the TURN credentials given out |
| `src/limiter.ts` | `ContrailLimiter`: one object for each client address or device that comes near a limit |
| `src/turn.ts` | Credentials from Cloudflare Realtime TURN |
| `tools/build.ts` | Puts the web sender and the site into one folder, with their headers |
| `tools/soak.ts` | Stays connected for a day and says how that went |

## Work on it

From the root of the repository, build the web sender once (`core/build-wasm.sh && bun run --cwd apps/web build`). Then, here:

```bash
cp .dev.vars.example .dev.vars
bun run dev                    # http://localhost:8787
bun run check && bun run test
```

The conformance suite checks a running relay from outside, this one or a deployed one:

```bash
bun spec/conformance/src/main.ts relay http://localhost:8787 --limits --slow
```

The workflow ["Deployed relay"](../../.github/workflows/relay.yml) does the same with the one that is deployed, from a computer on the open internet, and then casts through it with real browsers and a real display: once on one computer, and once between two on different networks. Start it by hand after a deployment. Some of GitHub's networks are of the kind that needs a TURN server. Without a key the second cast then gets as far as finding that out, and says so.

The unit tests see what the suite cannot: that rooms sleep with their sockets open, that a `ping` does not wake them, that nothing is left behind when everybody has gone, and what each thing costs. They run in Cloudflare's own runtime on your machine, and need no account.

## Files

The site has `/` and its own pages. The web sender has `/send` and every `/c/<device ID>`. As long as there is no site in `site/dist`, the web sender has `/` too.

Cloudflare serves files without running the Worker, and does not charge for that. Only `/v1/*`, `/c/*` and `/.well-known/*` run it. So the headers of files cannot come from the Worker: `tools/build.ts` takes them from `relay/core/src/web.ts` and writes them into `dist/_headers`. Both builds get the same ones, and that has consequences for the site:

- Scripts, styles, fonts and pictures come from the site itself. Nothing inline, except pictures as `data:`.
- Names under `/assets/` need a hash of their content, because browsers keep those files for a year.
- `404.html` is the page for everything that is not there. Without it, each such request runs the Worker.
- A file that both builds have must be the same in both. The build stops if it is not.

## Deploy

```bash
bun run --cwd ../../apps/web build     # and the site, if there is one
bun run deploy
```

`wrangler` needs a login (`wrangler login`), or a token in `CLOUDFLARE_API_TOKEN` that may edit Workers. The account is in `wrangler.toml`. The first time, the relay also needs a secret to sign tokens with:

```bash
openssl rand -base64 48 | bunx wrangler secret put TOKEN_SECRET
```

Nobody notices a deployment. Rooms are asleep nearly all the time, and take up the new code when they wake, with their sockets still open: a display that was visited every half minute kept its connection through three deployments. Should Cloudflare restart a room all the same, its devices dial again by themselves. Casts that are running go on in any case, because video does not go through here.

### Switch contrail.sh on

`https://contrail.caelen.workers.dev` always works. For the real name, take the `#` away from `routes` in `wrangler.toml` and deploy. The zone already has records for `contrail.sh` and `www.contrail.sh` that go through Cloudflare, which routes need. To go back, put the `#` in again and delete the two routes in the dashboard (Workers & Pages, contrail, Settings, Domains & Routes), because a deployment without them does not remove them.

Then start the workflow "Deployed relay" with `https://contrail.sh`. A zone has protections that `workers.dev` does not have, and we could not try them. If displays are turned away with 403 and browsers are not, it is the Browser Integrity Check: switch it off for `/v1/*` with a Configuration Rule.

Two settings of the zone make it better, and both are free. They are in the dashboard, not here:

- **SSL/TLS, Edge Certificates, Always Use HTTPS: on.** The Worker sends people from `http` to `https`, but it does not run for files.
- **Rules, Redirect Rules: from `www.contrail.sh/*` to `https://contrail.sh/$1`, 301.** Until then the Worker redirects what reaches it, and files on `www` carry a `Refresh` header, which browsers follow just as well.

### So that installed apps open links

`APPLE_APP_SITE_ASSOCIATION` and `ANDROID_ASSET_LINKS` in `wrangler.toml` hold the JSON for `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`. While they are empty, both are 404.

## TURN

Video goes straight from one device to the other. Behind most home routers a STUN server is enough for the two to find each other, and Cloudflare's is free, so everybody gets that one. Some offices and mobile networks need a TURN server in between, which passes the video on and costs money.

**Displays on Linux need the key as well, even to go direct.** Their network library, libnice, asks STUN servers in the way of 2003 up to version 0.1.22, which Ubuntu 24.04 and Debian 13 have, and Cloudflare's server does not answer that. A cast on the same network works, and so does one to a display with a public address, but one from another home does not. With a key it does, because a TURN server says what a STUN server would, and that request is of today. `bun e2e/src/stun.ts <host>:<port>` shows whether a server answers the old way. Google's, Twilio's and Nextcloud's do. `STUN_URLS` in `wrangler.toml` can name one of them, but then somebody else learns the address of everyone who casts. We tried it for an hour with Google's, between two computers of GitHub in different networks: 720p at 30 pictures a second, 44 ms behind, straight from one to the other.

**The relay needs two values to give out TURN credentials.** In the Cloudflare dashboard, under Realtime, TURN Server, create a key called `contrail`. The dashboard shows its ID and its secret, and the secret only this once. In this folder:

```bash
bunx wrangler secret put TURN_KEY_ID           # the ID of the key
bunx wrangler secret put TURN_KEY_API_TOKEN    # its secret
```

That is all. They work from the next request on. To see that they do, open a cast with `?ice=relay` in the address of the web sender: such a page uses nothing but TURN.

| Setting in `wrangler.toml` | | |
| --- | --- | --- |
| `TURN_CREDENTIALS_PER_DEVICE_AND_DAY` | 100 | A cast takes one for the display and two for the sender, and more every 45 minutes if it goes through TURN |
| `TURN_CREDENTIALS_PER_MONTH` | 20,000 | About 6,700 casts, whichever way they go |
| `TURN_GIGABYTES_PER_MONTH` | 900 | Needs a third value, see below. The first 1,000 GB each month are free |

A credential lasts one hour, and Cloudflare stops counting when it ends. Over a limit, without a key, or when the service does not answer within 1.2 seconds, devices get the STUN server alone.

**The number of credentials is a weak limit on money.** Most of them are never used, because nobody knows beforehand which cast will need TURN. But someone who is out to do harm can send as much as the line takes for an hour with each. Cloudflare's analytics know the real traffic, with half a minute's delay. Give the relay a token that may read them, and it looks every five minutes and stops at `TURN_GIGABYTES_PER_MONTH`. Then `TURN_CREDENTIALS_PER_MONTH` can be much higher:

```bash
bunx wrangler secret put TURN_ANALYTICS_TOKEN  # My Profile, API Tokens, with "Account Analytics: Read" for this account
```

We recommend it before the address is widely known. The three values are secrets. They belong into `wrangler secret put` or `.dev.vars`, never into a file that git knows.

## Limits

The limits of section 16 of the protocol are exact, and counted in Durable Objects. In front of them stands a rate limit of Cloudflare's own, 600 requests a minute for one address, which costs nothing. The checks run in the Worker, before a room is woken. A room takes 64 sockets of senders, 8 from one of them.

An address is only used to count: the object that counts it has a number for a name, and forgets everything when its limits have filled up again.

`ping` is 60 seconds here, twice as long as on a relay of one's own. Every third interval the room has to wake up and look for silent devices, and that is what an idle display costs most. We measured one: it wakes every three minutes for about 25 ms, which makes 12 seconds a day. In between it is asleep, and its socket stays open.

## What it costs

Prices as of December 2026: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [TURN](https://developers.cloudflare.com/realtime/turn/faq/). The numbers of requests follow from the code. `test/worker/registry.test.ts` holds the ones for codes in place.

| | Worker requests | Object requests | Rows written |
| --- | --- | --- | --- |
| **A display that is online all day** | | | |
| Renewing its code every 5 minutes | 288 | 288 | 288 |
| A new code every hour | 24 | 48 | 144 |
| Looking for silent sockets every 3 minutes | | 480 | 480 |
| Together | **312** | **816** | **912** |
| **A cast** | **8** | **19** | **18** |

A cast is: one page, one look at `/.well-known/contrail`, one code, one socket, three requests for TURN and one new code, with about 100 messages, of which twenty count as one request. A `ping` does not wake a room. Cloudflare's price list does not say whether it counts as a message. If it does, a display takes 80 more object requests a day.

**1,000 displays online all day, 5,000 casts, 5 % of them through TURN**, for 30 days:

| | A month | Included in the paid plan | Above that |
| --- | --- | --- | --- |
| Worker requests | 10.6 million | 10 million | $0.17 |
| Object requests | 27 million | 1 million | $3.90 |
| Rows written | 30 million | 50 million | |
| Time that objects are awake, at 20 ms for each request | 70,000 GB-s | 400,000 GB-s | |
| The paid plan | | | $5.00 |
| **Together, without TURN** | | | **$9** |
| TURN: 7,500 casts of 20 minutes at 6 Mbit/s | 6,750 GB | 1,000 GB | $288 |

So the relay costs next to nothing, and TURN is the bill. An hour of video through TURN is 2.7 GB at 6 Mbit/s, or 14 cents. The free 1,000 GB are about 370 hours of video a month. A relay as busy as this one would need 450,000 credentials a month, so it also needs `TURN_ANALYTICS_TOKEN` to know when to stop.

### On the free plan

It works, for **about 100 displays**. These are the limits that come first, for the whole account together and for each day, until midnight UTC:

| Limit | Enough for | What happens then |
| --- | --- | --- |
| 100,000 rows written | 110 displays | **No object with SQLite in the whole account can start any more**, those of other Workers included. The API answers 503 |
| 100,000 object requests | 120 displays | The same for objects that are called |
| 100,000 Worker requests | 320 displays, or 12,000 casts | `/v1/*` and `/c/*` answer 429, and other Workers of the account stop too |
| 10 ms of processor time for a request | | Half of them take 1 ms, and one in a hundred 8 |

Over a limit, the site and `/send` stay up, because files do not count. Casts that are running go on, and displays keep their code on the screen, but nobody can connect until midnight UTC. Everybody comes back by themselves.

**Anyone can use up a free plan on purpose.** Each request counts, also one that is refused, so a single computer can send 100,000 in a few minutes, and every other Worker in the account is down with this one. The paid plan ($5 a month) has no such ceiling. Before contrail.sh is announced, we recommend it, together with the two things below.

- **A spending limit** for Workers and for Durable Objects: [how to set one](https://developers.cloudflare.com/billing/manage/spend-management/). It covers the whole account.
- **A rate limiting rule for the zone** (Security, WAF, Rate limiting rules. One is free): paths that start with `/v1/` or `/c/`, more than 100 requests in 10 seconds from one address, block. What it stops does not count as a request. It works on contrail.sh, not on workers.dev.

## When something is wrong

**See what happens.** `bunx wrangler tail`, or Workers & Pages, contrail, Logs. Only warnings and errors are logged, `LOG_LEVEL = "info"` adds every sign-in. Nothing has a code, a token, an address or a whole device ID in it. `invocation_logs` has to stay off, because Cloudflare would write down the address of every request, and codes and device IDs are in some of them.

| In the log | |
| --- | --- |
| `sign_in_refused`, "does not go by that host" | Someone reaches the relay by a name that is not in `HOSTS` |
| `request_failed`, "Exceeded allowed …" | A limit of the free plan, or a spending limit |
| `turn_failed` | The TURN key is wrong or gone, or the service is down. Casts use STUN |
| `turn_credentials_used_up`, `turn_traffic_used_up` | No more TURN this month. Once each |
| `turn_traffic_unknown` | `TURN_ANALYTICS_TOKEN` may not read the analytics. Only the number of credentials limits TURN now |

**Go back.** `bunx wrangler rollback` returns to the version before, files included. Changing a secret makes a version too, so look at `bunx wrangler versions list` first, and name the one you want: `bunx wrangler rollback <version>`. The data in the objects stays as it is: codes on displays and the counts of TURN.

**TURN costs run away.** `bunx wrangler secret delete TURN_KEY_ID`. From then on nobody gets new credentials, and the old ones end within the hour. To cut those off at once, delete the key in the dashboard under Realtime, TURN Server. The analytics there show the traffic. Then make a new key, set lower limits, and set both values again.

**Change a secret.** `wrangler secret put` with a new value.

- `TOKEN_SECRET`: every token stops working. Devices get a new one by themselves with their next request.
- `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`: make the new key first, set both, and delete the old key an hour later.

**Someone floods it.** Block the address or the network under Security, WAF. If there are many, "Under Attack Mode" shows a check to browsers, and displays and apps cannot pass it, so it is a last resort.

**Switch everything off.** Delete the routes in the dashboard. Displays keep trying, at most every 30 seconds each.
