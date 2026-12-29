# <picture><source media="(prefers-color-scheme: dark)" srcset="design/icons/contrail-logo-on-dark.svg"><img src="design/icons/contrail-logo-on-light.svg" alt="Contrail" width="252" height="64"></picture>

Put a screen, a video or a file on any display, on the same network or over the internet. Open source, self-hosted if you like, and nobody needs an account.

![The home screen of a display: its name, the code to type, a QR code, and an aeroplane's trail across the evening sky](docs/home-screens/sky.webp)

The display shows a code. Whoever wants to share scans it, or opens the page and types it, and presses one button. The video goes straight from one device to the other, and what the server in between passes on is sealed, so it cannot look inside.

"Works today" is said of what has been run for real, on the thing itself. What is "in testing" has run in tests, emulators or simulators only. Nothing is in a store yet, and [contrail.sh/apps](https://contrail.sh/apps) says how to get each part.

| Send from | How far it is |
| --- | --- |
| [A browser](apps/web), with nothing to install | Works today, in Chromium and Firefox on Linux. Not yet tried in Safari or on a phone |
| [Chrome, Edge and Firefox](apps/extension), with an extension: a tab with its sound, or the video on a page | In testing |
| [Linux](apps/desktop) and [Windows](apps/desktop), with an app in the tray | In testing |
| [Mac](apps/apple), with an app in the menu bar | In testing |
| [Android](apps/android) phones and tablets | In testing |
| [iPhone and iPad](apps/apple) | In testing, and not yet on a real one |

| Show on | How far it is |
| --- | --- |
| [Linux PC](apps/receiver-linux) | In testing, on Linux computers in the cloud. Not yet on a PC with a screen and a graphics card |
| [Raspberry Pi](apps/receiver-linux/packaging) | In testing, and not yet on a real board |
| [Google TV and Fire TV](apps/android), and Android tablets | In testing |
| [Roku](apps/roku), for links | In testing |
| [Google Cast devices](interop) and [AirPlay devices](interop/airplay), from the command line | In testing |
| [Apple TV](apps/apple) | In testing, and not yet on a real one |
| [Windows and Mac](apps/desktop), as a part of the apps that send | In testing |

| For developers | How far it is |
| --- | --- |
| [JavaScript library](sdk/js), and [`<contrail-button>`](sdk/js/src/button) for your own pages | In testing, and not yet on npm |

The small server that brings the two together is called a relay. There is one at [contrail.sh](https://contrail.sh), and you can [run your own](relay/bun).

## Try it

You need a PC with Ubuntu 24.04, Debian 13 or newer, with [Rust](https://rustup.rs), to be the display, and a second computer on the same network.

**1. Get the code**, and the packages it needs.

```bash
git clone https://github.com/caelen-cater/contrail && cd contrail
```

```bash
sudo apt install -y $(cat apps/receiver-linux/packaging/*-packages.txt)
```

**2. Start the display.** The first time, this takes a few minutes. Then it fills the screen and shows a code. F11 leaves the full screen, and Ctrl+Q quits.

```bash
cargo run --release -p contrail-receiver
```

**3. Share.** On the other computer, open [contrail.sh](https://contrail.sh) and type the code. Press **Share this screen** and choose what to share. The display asks once whether to let the other computer in: press **Allow** there, or type the number it shows. **Stop sharing** brings the home screen back.

To play a video on the display, press **Link** and paste the address of an MP4 or HLS stream. Anyone else who opens the code gets the same controls, and everybody's stay in step.

**What does not work yet:** from another network, a link plays, but a screen, a file or a camera does not reach a display on the Ubuntu and Debian of today. That takes a TURN server, which contrail.sh does not have yet. [Why](relay/cloudflare/README.md#turn).

### With a relay of your own

Then nothing goes through contrail.sh. You need [Docker](https://docs.docker.com/engine/install/) as well. On the same computer:

```bash
docker compose -f relay/bun/docker-compose.yml up -d --build
```

```bash
cargo run --release -p contrail-receiver -- --relay "$(hostname -I | cut -d' ' -f1):8443"
```

The display shows the address to open, and remembers the relay. `--relay contrail.sh` goes back. The browser warns about the certificate the first time, because the relay made it itself. That is expected on a home network: go on to the page. Browsers only share a screen from an `https` page, which is why there is one at all.

If the two can't find each other, allow port 8443 (the relay) and port 27272 (the display) in the firewall of the Linux computer.

## Make it yours

Put the program where your shell finds it:

```bash
sudo install target/release/contrail-receiver /usr/local/bin/
```

The display has a page for its settings at <http://localhost:27272>. `contrail-receiver key` prints the key it asks for, and `contrail-receiver status` says where the page is when another program has that port. The same settings are on the command line, and in `~/.config/contrail/receiver.toml`, where each one is explained:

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

[All six](apps/receiver-linux/README.md#the-weather-and-the-clock) are `home.show_name`, `home.show_clock`, `home.show_date`, `home.weather`, `home.card` and `home.view`, which is where the sky is seen from: a hill over a bay, above the clouds, or each in turn. With `home.weather off`, nobody is asked for the weather.

There are [three home screens](docs/home-screens). With a page of your own instead, a small code stays in a corner, and a cast covers the page until it ends. Ubuntu needs [one more step](apps/receiver-linux/README.md#your-own-pages-on-ubuntu) for that.

Other programs can use the [local API](spec/openapi/receiver.yaml), for example to show a page for five minutes:

```bash
curl http://localhost:27272/v1/show -H "Authorization: Bearer $(contrail-receiver key)" \
  -d '{ "url": "https://example.org/announcement", "durationSec": 300 }'
```

- **On a Raspberry Pi or a computer without a desktop:** [apps/receiver-linux/packaging](apps/receiver-linux/packaging)
- **A relay on the internet:** [with Docker and TURN](relay/bun), or [on Cloudflare](relay/cloudflare), as the one at contrail.sh is

## Who can cast

By default the display asks before it lets in a device it does not know, with buttons, or with a number to type when nothing can press a button on it. The code changes after every cast and every hour, so that an old one is no use from home. Wrong guesses are counted on the display itself, not on the server.

A device proves who it is with a key it made itself. Between the two, everything is encrypted with [Noise](https://noiseprotocol.org), and a typed code goes through a password-authenticated key exchange, so that not even the relay can use it. [spec/PROTOCOL.md](spec/PROTOCOL.md) has all of it, and section 17 says what it does not protect from. If you find a weakness, please [report it in private](SECURITY.md).

Protected video (Netflix, Disney+ and others) can't be cast or mirrored: their owners only allow certain devices.

## Work on it

| Folder | |
| --- | --- |
| [`spec/`](spec) | The protocol, its schemas, test vectors, and a [conformance suite](spec/conformance) for any client or relay |
| [`core/`](core) | `contrail-core` in Rust, and its bindings |
| [`relay/`](relay) | `core` has the rules, `bun` runs them on your own machine, and `cloudflare` is the relay at contrail.sh |
| [`site/`](site) | The pages at contrail.sh |
| [`apps/`](apps) | `web` is the page that sends, `extension` the one for browsers, `desktop` for Linux and Windows, `receiver-linux` the display, and `android`, `apple` and `roku` |
| [`sdk/js/`](sdk/js) | The library for web pages, and the button |
| [`interop/`](interop) | Sending to Google Cast and AirPlay devices, with a command line for all of them |
| [`design/`](design) | Colours, type and icons for every app, from one file |
| [`e2e/`](e2e) | A relay, a receiver and real browsers, tested together |
| [`docs/`](docs) | [Architecture](docs/ARCHITECTURE.md) and [decisions](docs/DECISIONS.md) |

You need Rust with its WebAssembly target (`rustup target add wasm32-unknown-unknown`), [Bun](https://bun.sh) 1.4 and the packages from step 1. Then:

```bash
bun install && core/build-wasm.sh && bun run --cwd apps/web build
```

```bash
cargo test && cargo test -p contrail-receiver -p contrail-display -p contrail-media
```

```bash
cargo build -p contrail-receiver && bun run --cwd e2e test
```

The last one starts everything, shares a moving pattern from a browser, reads the decoded pictures, and measures how late they are. It needs `ffmpeg`, and `bunx playwright install chromium` once. [.github/workflows/ci.yml](.github/workflows/ci.yml) has the rest of the checks, and [CONTRIBUTING.md](CONTRIBUTING.md) what to know before you change something.

## Licence

[Apache-2.0](LICENSE). The fonts are under the [Open Font License](design/fonts). `core/notices.sh` lists the licences of everything that is built into the core and the receiver.
