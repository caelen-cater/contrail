# Contrail relay on Cloudflare

The hosted relay: one Worker called `contrail` that answers for everything. It is the API, the sockets, the web sender and the site. The rules it follows are in [`spec/PROTOCOL.md`](../../spec/PROTOCOL.md), section 5, and the part that is the same on every host is in [`relay/core`](../core). To run a relay on your own machine, use [`relay/bun`](../bun).

| Part | What it does |
| --- | --- |
| `src/worker.ts` | Takes every request that is not for a file, and passes it to the relay core |
| `src/room.ts` | `ContrailRoom`: one Durable Object for each display, with hibernating sockets |
| `src/registry.ts` | `ContrailRegistry`: one object in all, for the codes and for the TURN credentials given out |
| `src/limiter.ts` | `ContrailLimiter`: one object for each client address, and for each device that asks for codes or TURN |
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

A deployment does not arrive everywhere at once: for up to half a minute one computer of Cloudflare's has the new pages while the next one has none of their files, and the other way round. So `bun run deploy` goes in two steps when there are new files, first those with the old pages, and half a minute later the new pages (`tools/deploy.ts`). It also takes along the files that earlier deployments had in `/assets`, for a week after they were last part of a build, for pages that have been open for hours. `/files.json` holds the list.

### The address

The relay is at `https://contrail.sh`, through the two `routes` in `wrangler.toml`. They need records for `contrail.sh` and `www.contrail.sh` in the zone that go through Cloudflare. The records do not have to lead anywhere, because the Worker answers first. To take the relay off the address, delete the two routes in the dashboard (Workers & Pages, contrail, Settings, Domains & Routes): a deployment without them does not remove them.

`workers_dev` stays `false`. An address on `workers.dev` leads to the same relay and the same bill, but nothing that you set up for the zone stands in front of it: no rate limiting rule, no blocked address, no "Under Attack Mode". For a try-out under such an address, put it into `HOSTS` as well, because devices sign the name that they dialled.

A zone can turn requests away for reasons of its own. If displays get 403 and browsers do not, look under Security, Events in the zone: it names the rule.

Two settings of the zone make it better, and both are free. They are in the dashboard, not here:

- **SSL/TLS, Edge Certificates, Always Use HTTPS: on.** The Worker sends people from `http` to `https`, but it does not run for files.
- **Rules, Redirect Rules: from `www.contrail.sh/*` to `https://contrail.sh/$1`, 301.** Until then the Worker redirects what reaches it, and files on `www` carry a `Refresh` header, which browsers follow just as well.

Cloudflare asks browsers to report failed requests to `a.nel.cloudflare.com`, through two headers that it adds to every answer of a zone. An answer that has them already is left alone, so ours carry both with nothing in them (`src/quiet.ts`). The workflow "Deployed relay" checks that. The switch for the whole zone is under Network, Network Error Logging.

### So that installed apps open links

`APPLE_APP_SITE_ASSOCIATION` and `ANDROID_ASSET_LINKS` in `wrangler.toml` hold the JSON for `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`. While they are empty, both are 404.

## TURN

Video goes straight from one device to the other. Behind most home routers a STUN server is enough for the two to find each other, and Cloudflare's is free, so everybody gets that one. Some offices and mobile networks need a TURN server in between, which passes the video on and costs money.

**Displays on Linux need the key as well, even to go direct.** Their network library, libnice, asks STUN servers in the way of 2003 up to version 0.1.22, which Ubuntu 24.04 and Debian 13 have, and Cloudflare's server does not answer that. A cast on the same network works, but one from another home does not. With a key it does, because a TURN server says what a STUN server would, and that request is of today. `bun e2e/src/stun.ts <host>:<port>` shows whether a server answers the old way. Google's, Twilio's and Nextcloud's do. `STUN_URLS` in `wrangler.toml` can name one of them, but then somebody else learns the address of everyone who casts. We tried it with Google's, between two computers of GitHub in different networks: 720p at 30 pictures a second, 44 ms behind, straight from one to the other.

**The relay needs two values to give out TURN credentials.** In the Cloudflare dashboard, under Realtime, TURN Server, create a key called `contrail`. The dashboard shows its ID and its secret, and the secret only this once. In this folder:

```bash
bunx wrangler secret put TURN_KEY_ID           # the ID of the key
bunx wrangler secret put TURN_KEY_API_TOKEN    # its secret
```

That is all. They work from the next request on, and `turn` then stands among the `features` of `/.well-known/contrail`, which is what the site's page `/status` goes by. Without the key it does not, although everybody gets the STUN server. To see that they do, open a cast with `?ice=relay` in the address of the web sender: such a page uses nothing but TURN.

| Setting in `wrangler.toml` | | |
| --- | --- | --- |
| `TURN_CREDENTIALS_PER_DEVICE_AND_DAY` | 100 | A cast takes one for the display and two for the sender, and more every 45 minutes if it goes through TURN |
| `TURN_CREDENTIALS_PER_ADDRESS_AND_DAY` | 300 | About 100 casts from one home, school or office |
| `TURN_CREDENTIALS_PER_DAY` | 2,000 | A tenth of the month, so that a bad day does not cost the other thirty |
| `TURN_CREDENTIALS_PER_MONTH` | 20,000 | About 6,700 casts, whichever way they go |
| `TURN_GIGABYTES_PER_MONTH` | 900 | Needs a third value, see below. The first 1,000 GB each month are free |

A credential lasts one hour, and Cloudflare stops counting when it ends. Over a limit, without a key, or when the service does not answer within 1.2 seconds, devices get the STUN server alone.

**The number of credentials is a weak limit on money, and it can be used up on purpose.** Most credentials are never used, because nobody knows beforehand which cast will need TURN. But someone who is out to do harm can send as much as the line takes for an hour with each. And someone with a handful of addresses can take all of a day's credentials, and then nobody else gets TURN until midnight UTC. Cloudflare's analytics know the real traffic, with half a minute's delay. Give the relay a token that may read them, and it looks every five minutes and stops at `TURN_GIGABYTES_PER_MONTH`. The three numbers above it can then be ten times as high:

```bash
bunx wrangler secret put TURN_ANALYTICS_TOKEN  # My Profile, API Tokens, with "Account Analytics: Read" for this account
```

**Do not switch TURN on for the public without this third value.** Traffic can still go over the limit by what the credentials that are out already carry in their last hour, because the relay stops giving out new ones and cannot take old ones back. "TURN costs run away" below says how to. The three values are secrets. They belong into `wrangler secret put` or `.dev.vars`, never into a file that git knows.

## Limits

The limits of section 16 of the protocol are exact, and counted in Durable Objects. In front of them stands a rate limit of Cloudflare's own, 600 requests a minute for one address, which costs nothing. The checks run in the Worker, before a room is woken. A room takes 64 sockets of senders, 8 from one of them. When it is full, the address with the most sockets in it gives one up to somebody from another address, so nobody can shut the others out alone.

Some limits are there for the bill, and count what one client address does in all: 1,000 open sockets, 300 new codes in 10 minutes and a million envelopes an hour. By calculation, that keeps what one address can cost through its sockets to two or three dollars a day. Plain requests are another matter, and so are many addresses: see "Before the address is widely known".

A device that does not read what it is sent is cut off when a megabyte waits for it. Cloudflare takes frames of up to 32 MB before the Worker sees them, and the Worker then closes the socket. It cannot refuse them earlier. When there are too many at once, Cloudflare closes some of those sockets itself, with 1013. We sent 24 frames of 31 MB to one room at the same moment, and the display in it kept its connection.

Nor can a Worker end a connection by itself. It can only ask, with a Close frame, and somebody who ignores that can go on sending, at our expense. After 5,000 more frames the room starts again, which does end all its connections, and that address gets no new ones for an hour. The others are back within a second or so. Casts that are running do not notice.

`ping` is 60 seconds here, twice as long as on a relay of one's own. Every third interval the room has to wake up and look for silent devices, and that is what an idle display costs most. We measured one: it wakes every three minutes for about 25 ms, which makes 12 seconds a day. In between it is asleep, and its socket stays open.

## What the relay keeps

Nothing that says who cast what. An address is only used to count. What counts it, and the sockets while they are open, hold a number that only this Worker can work out from the address, and the count is deleted when the limits have filled up again. A code is kept with the device ID of its display. It is deleted ten to fifteen minutes after it ends, because until then it must not go to another display. With a TURN key, the relay also counts who got credentials today, by device ID and by that number, and deletes that at midnight UTC. How many there were on each day, for everybody together, stays until the month is over. An alarm does all this, so it happens also when nobody is there. The logs hold no code, no token, no address and no whole device ID.

Deleted is not gone at once: Cloudflare can take the storage of an object back to any moment of the last 30 days, and so can whoever has the account. Cloudflare also keeps numbers of its own for 90 days: when each object was awake, and how much it did. The object of a room is known there by a number and not by the device ID of its display. Rooms from before 28 December 2026 were made by device ID and keep that name for good. Only test displays had such rooms.

## What it costs

Prices as of December 2026: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [TURN](https://developers.cloudflare.com/realtime/turn/faq/). The numbers of requests follow from the code. `test/worker/registry.test.ts` holds the ones for codes in place.

| | Worker requests | Object requests | Rows written |
| --- | --- | --- | --- |
| **A display that is online all day** | | | |
| Renewing its code every 5 minutes | 288 | 288 | 288 |
| A new code every hour | 24 | 72 | 144 |
| Looking for silent sockets every 3 minutes | | 480 | 480 |
| Together | **312** | **840** | **912** |
| **A cast** | **8** | **21** | **23** |

A cast is: one page, one look at `/.well-known/contrail`, one code, one socket, three requests for TURN and one new code, with about 100 messages, of which twenty count as one request. A `ping` does not wake a room. Cloudflare's price list does not say whether it counts as a message. If it does, a display takes 80 more object requests a day.

Codes that have ended are cleared away for all displays together. That takes one object request and one row each time, 96 times a day when one display is online and at most 288 when there are many, so it is not in the table.

**1,000 displays online all day, 5,000 casts, 5 % of them through TURN**, for 30 days:

| | A month | Included in the paid plan | Above that |
| --- | --- | --- | --- |
| Worker requests | 10.6 million | 10 million | $0.17 |
| Object requests | 28 million | 1 million | $4.10 |
| Rows written | 31 million | 50 million | |
| Time that objects are awake, at 20 ms for each request | 71,000 GB-s | 400,000 GB-s | |
| The paid plan | | | $5.00 |
| **Together, without TURN** | | | **$9** |
| TURN: 7,500 casts of 20 minutes at 6 Mbit/s | 6,750 GB | 1,000 GB | $288 |

So the relay costs next to nothing, and TURN is the bill. An hour of video through TURN is 2.7 GB at 6 Mbit/s, or 14 cents. The free 1,000 GB are about 370 hours of video a month. A relay as busy as this one would need 450,000 credentials a month, so it also needs `TURN_ANALYTICS_TOKEN` to know when to stop.

### On the free plan

It works, for **about 100 displays**. These are the limits that come first, for the whole account together and for each day, until midnight UTC:

| Limit | Enough for | What happens then |
| --- | --- | --- |
| 100,000 rows written | 110 displays | **No object with SQLite in the whole account can start any more**, those of other Workers included. The API answers 500 or 503 |
| 100,000 object requests | 120 displays | The same for objects that are called |
| 100,000 Worker requests | 320 displays, or 12,000 casts | `/v1/*` and `/c/*` answer 429, and other Workers of the account stop too |
| 10 ms of processor time for a request | | Half of them take 1 ms, and one in a hundred 8 |

Over a limit, the site and `/send` stay up, because files do not count. Casts that are running go on, and displays keep their code on the screen, but nobody can connect until midnight UTC. Everybody comes back by themselves.

**Anyone can use up a free plan on purpose.** Each request counts, also one that is refused, so a single computer can send 100,000 in a few minutes, and every other Worker in the account is down with this one. The paid plan ($5 a month) has no such ceiling.

### Before the address is widely known

We recommend the paid plan, and with it three things. None of them is a wall.

- **An email alert and a spending limit** for Workers and for Durable Objects: [how to set them](https://developers.cloudflare.com/billing/manage/spend-management/). Both cover the whole account. The limit "does not guarantee a maximum invoice amount", and messages on sockets that are already open go on through it. So take the alert as the thing that wakes you, and "Switch everything off" below as the thing that stops it.
- **A rate limiting rule for the zone** (Security, WAF, Rate limiting rules. One is free): paths that start with `/v1/` or `/c/`, more than 100 requests in 10 seconds from one address, block. What it stops does not count as a request. It works on contrail.sh, not on workers.dev, and it sees only the opening of a socket, not what goes through it afterwards. That is what the limits of the relay are for.
- **`TURN_ANALYTICS_TOKEN`**, if there is a TURN key.

## When something is wrong

**See what happens.** `bunx wrangler tail`, or Workers & Pages, contrail, Logs. Only warnings and errors are logged, `LOG_LEVEL = "info"` adds every sign-in. Nothing has a code, a token, an address or a whole device ID in it. `invocation_logs` has to stay off, because Cloudflare would write down the address of every request, and codes and device IDs are in some of them.

| In the log | |
| --- | --- |
| `sign_in_refused`, "does not go by that host" | Someone reaches the relay by a name that is not in `HOSTS` |
| `request_failed`, "Exceeded allowed …" | A limit of the free plan, or a spending limit |
| `turn_failed` | The TURN key is wrong or gone, or the service is down. Casts use STUN |
| `turn_credentials_used_up` | No more TURN today, or this month if `month` is the whole of it. Once |
| `turn_traffic_used_up` | No more TURN this month. Once |
| `room_reset` | A device went on sending after its socket was closed, so its room started again without it |
| `limit_unknown` | A counter did not answer. Tries at a code are refused then, and everything else goes on |
| `turn_traffic_unknown` | `TURN_ANALYTICS_TOKEN` may not read the analytics. Only the number of credentials limits TURN now |

**Go back.** `bunx wrangler rollback` returns to the version before, files included. Changing a secret makes a version too, so look at `bunx wrangler versions list` first, and name the one you want: `bunx wrangler rollback <version>`. The data in the objects stays as it is: codes on displays and the counts of TURN.

**TURN costs run away.** `bunx wrangler secret delete TURN_KEY_ID`. From then on nobody gets new credentials, and the old ones end within the hour. To cut those off sooner, delete the key in the dashboard under Realtime, TURN Server, which takes effect within a short while. The analytics there show the traffic. Then make a new key, set lower limits, and set both values again.

**Change a secret.** `wrangler secret put` with a new value.

- `TOKEN_SECRET`: every token stops working. Devices get a new one by themselves with their next request.
- `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`: make the new key first, set both, and delete the old key an hour later.

**Someone floods it.** Block the address or the network under Security, WAF. That keeps out new sockets and leaves open ones alone, so close those as well, as below. If there are many addresses, "Under Attack Mode" shows a check to browsers, and displays and apps cannot pass it, so it is a last resort.

**Switch everything off.** Deleting the routes is not enough, because open sockets stay open.

```bash
bunx wrangler deploy --var SWITCHED_OFF:true
```

From then on `/v1/*` and `/.well-known/*` answer 503, and each room closes its sockets when it next wakes up, which takes four minutes at most. When we tried it, a test display was cut off after less than three. The site and the page that sends stay, and the page says that the relay is out of order. Casts that are running go on. `bun run deploy` switches it on again, and everybody comes back by themselves: devices keep trying, at most every 30 seconds each. To close every socket once and go on, do one after the other, with five minutes in between.

To take the site away too, delete the routes in the dashboard.
