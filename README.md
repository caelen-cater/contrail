# <picture><source media="(prefers-color-scheme: dark)" srcset="design/icons/contrail-logo-on-dark.svg"><img src="design/icons/contrail-logo-on-light.svg" alt="Contrail" width="252" height="64"></picture>

Put a screen, a video or a file on any display, on the same network or over the internet. Open source, self-hosted if you like, and nobody needs an account.

![The home screen of a display: its name, the code to type, a QR code, and an aeroplane's trail across the evening sky](docs/home-screens/sky.webp)

The display shows a code. Whoever wants to share scans it, or opens the page and types it, and presses one button. The video goes straight from one device to the other, and what the server in between passes on is sealed, so it cannot look inside.

| Part | What it does | State |
| --- | --- | --- |
| [Receiver for Linux](apps/receiver-linux) | Turns a laptop, a small computer or a Raspberry Pi into a display | Works on a PC. Not yet tried on a real Raspberry Pi |
| [Web sender](apps/web) | Shares a screen, a link, a file or a camera from a browser | Works in Chromium, and shares a screen from Firefox on Linux. Not yet tried in Safari |
| [Desktop app](apps/desktop) | Shares from the tray of a computer, and makes it a display | Works on Linux and Windows, on GitHub's computers and in containers. Not yet tried on a PC of somebody's own |
| [Relay](relay/bun) | Helps the two find each other. You can run your own | Works |
| [Core](core) | The protocol in Rust, for JavaScript, Swift and Kotlin too | Works |
| [Browser extension](apps/extension) | Sends a tab with its sound, a window, a screen, a link or the video on a page | Works in Chromium and Firefox on Linux. Not in the shops yet |
| [For web pages](sdk/js) | A button that sends a page's video to a display, and the library behind it | Works in Chromium |
| Phones, TVs | | [To be built](prompts) |

## Try it

You need a Linux computer with Ubuntu 24.04, Debian 13 or newer, with [Docker](https://docs.docker.com/engine/install/) and [Rust](https://rustup.rs), and a second computer on the same network.

**1. Get the code and start a relay.** The first time, this takes a few minutes.

```bash
git clone <the address of this repository> contrail && cd contrail
```

```bash
docker compose -f relay/bun/docker-compose.yml up -d --build
```

**2. Start the receiver**, on the same computer. It fills the screen. F11 leaves the full screen, and Ctrl+Q quits.

```bash
sudo apt install -y $(cat apps/receiver-linux/packaging/*-packages.txt)
```

```bash
cargo run --release -p contrail-receiver -- --relay "$(hostname -I | cut -d' ' -f1):8443"
```

**3. Share.** On the other computer, open the address that the display shows and type the code. Press **Share this screen** and choose what to share. The display asks once whether to let the other computer in: press **Allow** there, or type the number it shows. **Stop sharing** brings the home screen back.

The browser warns about the certificate the first time, because the relay made it itself. That is expected on a home network: go on to the page. Browsers only share a screen from an `https` page, which is why there is one at all.

To play a video on the display, press **Play a link** and paste the address of an MP4 or HLS stream. Anyone else who opens the code gets the same controls, and everybody's stay in step.

If the two can't find each other, allow port 8443 (the relay) and port 27272 (the receiver) in the firewall of the Linux computer.

## Make it yours

Put the program where your shell finds it:

```bash
sudo install target/release/contrail-receiver /usr/local/bin/
```

The receiver has a page for its settings at <http://localhost:27272>. `contrail-receiver key` prints the key it asks for. The same settings are on the command line, and in `~/.config/contrail/receiver.toml`, where each one is explained:

```bash
contrail-receiver set name "Meeting room"
```

```bash
contrail-receiver set home.screen board
```

```bash
contrail-receiver set home.url https://example.org/dashboard
```

The home screen shows the weather once the display knows where it is. It asks nobody until you say:

```bash
contrail-receiver set place "Chicago"
```

Weather data by [Open-Meteo.com](https://open-meteo.com/), whose free service is for non-commercial use. [What it is told, and how to use your own](apps/receiver-linux/README.md#the-weather-and-the-clock).

What the home screen shows besides the code is yours to choose: the display's name, the clock, the date, how much of the weather, and whether the card with the code is tall or wide.

```bash
contrail-receiver set home.show_name off
```

```bash
contrail-receiver set home.weather detailed
```

[All five](apps/receiver-linux/README.md#the-weather-and-the-clock) are `home.show_name`, `home.show_clock`, `home.show_date`, `home.weather` and `home.card`.

There are [three home screens](docs/home-screens). With a page of your own instead, a small code stays in a corner, and a cast covers the page until it ends. Ubuntu needs [one more step](apps/receiver-linux/README.md#your-own-pages-on-ubuntu) for that.

Other programs can use the [local API](spec/openapi/receiver.yaml), for example to show a page for five minutes:

```bash
curl http://localhost:27272/v1/show -H "Authorization: Bearer $(contrail-receiver key)" \
  -d '{ "url": "https://example.org/announcement", "durationSec": 300 }'
```

- **On a Raspberry Pi or a computer without a desktop:** [apps/receiver-linux/packaging](apps/receiver-linux/packaging)
- **A relay on the internet, with a domain and TURN:** [relay/bun](relay/bun)

## Who can cast

By default the display asks before it lets in a device it does not know, with buttons, or with a number to type when nothing can press a button on it. The code changes after every cast and every hour, so that an old one is no use from home. Wrong guesses are counted on the display itself, not on the server.

A device proves who it is with a key it made itself. Between the two, everything is encrypted with [Noise](https://noiseprotocol.org), and a typed code goes through a password-authenticated key exchange, so that not even the relay can use it. [spec/PROTOCOL.md](spec/PROTOCOL.md) has all of it, and section 17 says what it does not protect from.

Protected video (Netflix, Disney+ and others) can't be cast or mirrored: their owners only allow certain devices.

## Work on it

| Folder | |
| --- | --- |
| [`spec/`](spec) | The protocol, its schemas, test vectors, and a [conformance suite](spec/conformance) for any client or relay |
| [`core/`](core) | `contrail-core` in Rust, and its bindings |
| [`relay/`](relay) | `core` has the rules, `bun` runs them on your own machine |
| [`apps/`](apps) | The receiver for Linux and the web sender |
| [`design/`](design) | Colours, type and icons for every app, from one file |
| [`e2e/`](e2e) | A relay, a receiver and real browsers, tested together |
| [`docs/`](docs) | [Architecture](docs/ARCHITECTURE.md) and [decisions](docs/DECISIONS.md) |
| [`prompts/`](prompts) | How to start on each of the missing apps |

You need Rust with its WebAssembly target (`rustup target add wasm32-unknown-unknown`), [Bun](https://bun.sh) 1.4 and the packages from step 2. Then:

```bash
bun install && core/build-wasm.sh && bun run --cwd apps/web build
```

```bash
cargo test && cargo test -p contrail-receiver -p contrail-display -p contrail-media
```

```bash
cargo build -p contrail-receiver && bun run --cwd e2e test
```

The last one starts everything, shares a moving pattern from a browser, reads the decoded pictures, and measures how late they are. It needs `ffmpeg`, and `bunx playwright install chromium` once. [.github/workflows/ci.yml](.github/workflows/ci.yml) has the rest of the checks.

## Licence

[Apache-2.0](LICENSE). The fonts are under the [Open Font License](design/fonts). `core/notices.sh` lists the licences of everything that is built into the core and the receiver.
