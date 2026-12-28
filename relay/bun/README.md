# Contrail relay

The self-hosted relay: one Bun program that lets displays and senders find each other, passes their encrypted messages on, and serves the web sender. It never sees what is cast. The rules it follows are in [`spec/PROTOCOL.md`](../../spec/PROTOCOL.md), section 5, and the part that is not specific to Bun is in [`relay/core`](../core).

## Run it

With Docker, from this folder:

```bash
docker compose up -d
docker compose logs relay
```

The log says which address to open. On the computer that runs the relay, that is `http://localhost:8080`. From any other, it is `https://<address>:8443`, because browsers only share a screen from an `https` page.

The relay made the certificate for that address itself, so the browser warns the first time. The log also shows the certificate's fingerprint, to compare with what the browser shows. The certificate is renewed when it runs out or when the machine gets a new address, and then the browser asks again. A fixed address in the router avoids that.

Without Docker, with [Bun](https://bun.com) 1.4 or later and [Rust](https://rustup.rs), from the root of the repository:

```bash
rustup target add wasm32-unknown-unknown
bun install
core/build-wasm.sh
bun run --cwd apps/web build
cd relay/bun && bun start
```

## Configure it

Copy `.env.example` to `.env`. Every setting is explained there, and none is needed to start. After a change, run `docker compose up -d` again, or restart the relay.

`PUBLIC_HOST` is the one to know. It is the name people reach the relay by. A device signs the name it dialled, and the relay turns down any other, so that nobody can stand in between. Without `PUBLIC_HOST`, only names of a home or office network are accepted: private addresses, this machine's own addresses and name, and names such as `box.local`. If the log has `sign_in_refused` with a `dialled` that should have worked, add that name to `PUBLIC_HOST`.

## On the internet

Whichever way you choose, set `TURN_URLS` as well, as [TURN](#turn) says. Its first address names the STUN server, which tells a device what its own address looks like from outside, and devices know no other. Without `TURN_URLS` they get none, so only devices on the same network can send a screen or a file to each other. Links play all the same, because the display fetches those itself.

**With the Caddy in this folder.** Point a domain at the machine, open ports 80 and 443, set `PUBLIC_HOST=relay.example.org`, `BIND=127.0.0.1` and `TURN_URLS`, and run

```bash
docker compose --profile caddy up -d
```

Caddy gets the certificate and renews it. `BIND` keeps everybody else away from the relay's own ports.

**Behind your own proxy.** Pass everything to port 8080, WebSockets included, with the `Host` header unchanged, and set `TRUST_PROXY` to the proxy's address. Otherwise everybody behind the proxy shares one rate limit, and the log warns about it. For nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Host $http_host;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_read_timeout 120s;
}
```

If the proxy is on the same machine, set `BIND=127.0.0.1` too.

**With a certificate from files.** Set `TLS_CERT_FILE` and `TLS_KEY_FILE`, and `HTTPS_PORT=443`. In Docker, the relay does not run as root and cannot take a port under 1024 on the machine's own network, so use Caddy there.

## TURN

Video goes straight from one device to the other. When a firewall prevents that, it goes through a TURN server, and `docker-compose.yml` has one: coturn. It answers as a STUN server too, on the same port. It waits without opening a port until `TURN_URLS` is set. At home you do not need it.

1. Set `TURN_URLS` in `.env`, as the example there shows, with a name or address that people outside can reach.
2. Open 3478 for UDP and TCP, and 49160 to 49659 for UDP.
3. If the machine is behind NAT, as most cloud servers are, set `TURN_EXTERNAL_IP`.

The relay makes the secret that the two share, and coturn refuses to start without it.

**Networking.** The containers use the network of the machine itself (`network_mode: host`), not one of Docker's. coturn needs a port for every connection, and Docker is slow when it has to publish hundreds of them. The relay needs to see real client addresses for its rate limits, and the machine's own for its certificate. This works on Linux as it is. In Docker Desktop, switch on "Enable host networking" first.

**What it costs.** `docker/turnserver.conf` stops people from reaching your own network through the server, and limits each device and each connection, but not the total. On a connection that is billed by traffic, set a limit with your provider.

**Privacy.** coturn's log holds whole device IDs and client addresses.

To run the relay alone, without the compose file:

```bash
docker run -d --network host -v contrail:/data contrail-relay
```

With `-p` in place of `--network host`, set `PUBLIC_HOST` to the address and port that people open, such as `192.168.1.20:8443`. The relay cannot find that out from inside the container.

## Backups

Everything the relay keeps is in its data folder: the `data` volume, or `DATA_DIR`. Losing it does little harm. Displays get a new code, devices sign in again by themselves, and browsers warn about a new certificate once. Pairings are on the devices, not here. If you do copy it, stop the relay first, and keep the copy private, because `token-secret` and `tls/key.pem` are secrets.

## Upgrades

```bash
git pull
docker compose up -d --build
```

Devices reconnect within a few seconds, and codes on displays stay the same. Casts that are running go on.

## Watching it

`GET /healthz` answers 200 while the relay works. The log is one JSON object per line. At the default level it has no codes, no tokens, and only the start of device IDs and addresses.

`sign_in_refused` says why a device was turned down. `closed` with code 4008 means that one went over a limit.

## Working on it

```bash
bun run check && bun run test                         # here, and in ../core
bun run dev                                           # restarts on every change
docker build -f relay/bun/Dockerfile -t contrail-relay .                           # from the root
docker build -f relay/bun/Dockerfile --target relay-only -t contrail-relay .       # without the web sender
docker buildx build -f relay/bun/Dockerfile --platform linux/amd64,linux/arm64 .   # for both kinds of machine
```

The conformance suite checks a running relay from outside:

```bash
bun spec/conformance/src/main.ts relay http://localhost:8080
```
