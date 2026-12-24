# Contrail receiver for Linux

Turns a computer into a display that people can share to. The [README](../../README.md) at the top says how to start it. For a Raspberry Pi, or any computer without a desktop, see [`packaging/`](packaging).

```
contrail-receiver --help
```

It has three ways to use a display, chosen by itself or with `--display`:

| | |
| --- | --- |
| `window` | A window on a normal desktop, full screen to begin with. `--windowed` starts it small. F11 changes between the two, Ctrl+Q quits |
| `kiosk` | The whole display of a small computer, under labwc. Built with `--no-default-features --features kiosk` |
| `headless` | Nothing to see. For tests |

## Where things are

| File | What it does |
| --- | --- |
| `src/app.rs` | The loop that everything goes through: engine, player, display, local API |
| `src/engine.rs`, `src/wire.rs` | The protocol engine of `contrail-core`, and the sockets and requests it asks for |
| `src/media/` | GStreamer. `playback.rs` for links and files, `mirror.rs` for WebRTC. Knows nothing about the protocol |
| `src/director.rs` | What is on the display: home, black, cast, or a page from the local API |
| `src/stage/` | Puts it there: `desktop.rs`, `kiosk/`, `headless.rs` |
| `src/web.rs` | The local API, the settings page, and the pages below |
| `ui/` | [Home screens](ui/README.md), prompt and settings, as plain web pages |
| `src/trust.rs` | Which certificates to accept from a relay |

Settings are in `~/.config/contrail/receiver.toml` ([all of them, explained](receiver.example.toml)), keys and paired devices in `~/.local/state/contrail`.

## Build it

The packages it needs on Ubuntu 24.04 and Debian 13 are in `packaging/build-packages.txt` and `packaging/run-packages.txt`.

```
cargo build --release -p contrail-receiver
```

The program is `target/release/contrail-receiver`, and needs no other files.

What it can decode depends on the machine. It asks GStreamer at the start, tells senders only what works, and logs the result: `can decode video=h264 (vah264dec), vp8 (vp8dec)`.

## Your own pages on Ubuntu

Ubuntu 23.10 and later let only programs with an AppArmor profile make user namespaces, and WebKit needs those to keep web pages away from the rest of the computer. Without one, the receiver works and shows its own screens, but no page of yours: not as the home screen, and not with `contrail-receiver show`. This installs the program and a profile for it:

```
sudo install target/release/contrail-receiver /usr/local/bin/
sudo install -m 644 apps/receiver-linux/packaging/apparmor/contrail-receiver /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/contrail-receiver
```

Debian, Fedora and Raspberry Pi OS need none of this.

## Tests

```
cargo test -p contrail-receiver
```

The end-to-end test in [`e2e/`](../../e2e) runs the real thing with real browsers. `CONTRAIL_FRAMES_TO=<file>` makes the headless display write down a small copy of every picture, which is how that test measures delay. `tests/kiosk/run.sh` does the same for the kiosk, in a container.
