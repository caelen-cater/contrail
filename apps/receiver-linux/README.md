# Contrail receiver for Linux and Windows

Turns a computer into a display that people can share to. On Windows it is a part of the [desktop app](../desktop), which starts it. The [README](../../README.md#try-it) at the top says how to start it. For a Raspberry Pi, or any computer without a desktop, see [`packaging/`](packaging).

```
contrail-receiver --help
```

It has three ways to use a display, chosen by itself or with `--display`:

| | |
| --- | --- |
| `window` | A window on a normal desktop, of Linux or Windows, full screen to begin with. `--windowed` starts it small. F11 changes between the two, Ctrl+Q quits |
| `kiosk` | The whole display of a small computer, under labwc. Built with `--no-default-features --features kiosk` |
| `headless` | Nothing to see. For tests |

## Where things are

| Folder or file | What it does |
| --- | --- |
| `src/main.rs`, `src/cli.rs` | Starts everything, and the command line |
| `src/stage/` | Puts pages and video on the display: `desktop.rs` and `kiosk/` on Linux, `windows.rs` on Windows |
| `ui/` | [Home screens](ui/README.md), prompt and settings, as plain web pages |
| `crates/display/` | Being a display, without the display itself. The desktop app is built on it as well |
| `crates/media/` | GStreamer. `playback.rs` for links and files, `mirror.rs` for WebRTC, `beside.rs` for the pictures of another program. Knows nothing about the protocol |

In `crates/display/src`:

| File | What it does |
| --- | --- |
| `app.rs` | The loop that everything goes through: engine, player, display, local API |
| `engine.rs`, `wire.rs` | The protocol engine of `contrail-core`, and the sockets and requests it asks for |
| `director.rs` | What is on the display: home, black, cast, or a page from the local API |
| `stage/` | What a stage is told and what it says, and `headless.rs`, which has nothing to show |
| `web.rs` | The local API, the settings page, and the pages in `ui/` |
| `weather.rs` | The weather for the home screen, and the towns to choose a place from |
| `airplay.rs` | Runs the owner's own UxPlay beside the display, once that is switched on |
| `trust.rs` | Which certificates to accept from a relay |

Settings are in `~/.config/contrail/receiver.toml` ([all of them, explained](receiver.example.toml)), keys and paired devices in `~/.local/state/contrail`. On Windows that is `%APPDATA%\Contrail\receiver.toml` and `%LOCALAPPDATA%\Contrail`.

## Build it

The packages it needs on Ubuntu 24.04 and Debian 13 are in `packaging/build-packages.txt` and `packaging/run-packages.txt`.

```
cargo build --release -p contrail-receiver
```

The program is `target/release/contrail-receiver`, and needs no other files.

Started without a word, it uses the relay at contrail.sh, and people go there to share to it. For [a relay of your own](../../relay/bun), start it with `--relay 192.168.1.5:8443`. It remembers that, and `--relay contrail.sh` goes back. With contrail.sh, a screen, a file or a camera from another network does not arrive on Ubuntu 24.04 or Debian 13, because the relay there has no TURN server yet and libnice, which those two have, [gets no answer from its STUN server](../../relay/cloudflare/README.md#turn). Links play from anywhere.

What it can decode depends on the machine. It asks GStreamer at the start, tells senders only what works, and logs the result: `can decode video=h264 (vah264dec), vp8 (vp8dec)`.

## The weather and the clock

The home screen shows the time, and the weather once you have said where the display is. A display tells nobody where it is, so until then it knows no place, shows no weather and asks nobody anything.

```
contrail-receiver set place "Chicago"
```

This looks the town up, takes the first one the service finds, as a rule the largest of that name, and says which one that was. The settings page shows up to five to choose from. `set place 41.88,-87.63` is for a place without a name, and `set place ""` makes the display forget.

**Weather data by [Open-Meteo.com](https://open-meteo.com/)**, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It needs no key and no account. Their free service is for non-commercial use, as their [terms](https://open-meteo.com/en/terms) say. For anything else they sell a key, and their server is open source and can be run at home. `weather.service` and `weather.lookup` in the settings take either: the address of your own copy, or theirs with `?apikey=...` at its end.

What the display sends, about every 15 minutes while its home screen shows the weather: the latitude and the longitude with two decimals, which is about a kilometre, and the unit. Not its name, not its ID. The receiver rounds what it is given, and neither writes nor sends anything finer. The service sees the address the question comes from, as every website does. When no answer comes, the display waits a minute and then twice as long each time, up to half an hour. An answer that is more than two hours old is not shown any more. The board, the chart and a page of your own show no weather, so with them nobody is asked, as with `home.weather off`.

| Setting | |
| --- | --- |
| `weather.unit` | `auto`, `c` or `f`. Auto is Fahrenheit in the United States, Liberia, Myanmar, the Bahamas, Belize, the Cayman Islands, Palau, Micronesia and the Marshall Islands, going by the country of the place, and Celsius everywhere else. A place that is only numbers has no country: say `set weather.unit f` there |
| `home.clock` | `auto`, `12` or `24`. Auto writes the time as is usual in the language the computer is set to |

What the home screen shows besides the code is up to you. These are on the settings page under "On the home screen", and take effect at once:

| Setting | |
| --- | --- |
| `home.show_name` | `on` or `off`. The name of the display. On unless you say |
| `home.show_clock` | `on` or `off`. On unless you say |
| `home.show_date` | `on` or `off`. Off unless you say |
| `home.weather` | `off`, `simple` or `detailed`. Simple is a small picture of the sky and the temperature. Detailed adds the sky in words, today's high and low, and the place. Simple unless you say. None of it shows before the display has a place. With `off` nobody is asked for the weather: the sun and the moon still go by the place, and the sky has fair weather of its own |
| `home.card` | `tall` or `wide`: the code under the QR code, or beside it. Tall unless you say |
| `home.view` | `ground`, `above` or `turns`: the sky from a hill over a bay, from above the clouds, or each for half an hour. Each in turn unless you say, because above the clouds it is fine on grey days too |

`contrail-receiver set home.show_name off` takes `on`, `off`, `yes`, `no`, `true` and `false`. In the settings file the three switches are `true` or `false`. The clock, the date, the weather, the shape of the card and the view are for `sky`. `board` and `chart` have the name and nothing else of these. `contrail-receiver status` says what is chosen.

The living sky needs a graphics card, about as good as the one built into a PC of the last years. On a Raspberry Pi, on a computer with 1 GB of memory or less, and where there is no graphics card, the sky shows finished pictures of the same view, which follow the hours and the weather (`lite` in its state). The receiver decides that by itself, and the page does the same when it finds that the card is too slow.

## AirPlay

iPhones, iPads and Macs can show their screen on this display with UxPlay, a program by other people that you install yourself. It is off until you switch it on, on the settings page or like this:

```
sudo apt install uxplay
contrail-receiver set airplay.enabled on
```

[`interop/README.md`](../../interop/README.md#from-apples-devices-to-a-contrail-display) says how the two work together, what does not work, and why none of UxPlay is in Contrail. A build without the feature `airplay` cannot do it at all.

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

The end-to-end test in [`e2e/`](../../e2e) runs the real thing with real browsers. `CONTRAIL_FRAMES_TO=<file>` makes the headless display write down a small copy of every picture, which is how that test measures delay. `bun src/window.ts` there looks at the colours of the real window, on a desktop that nobody sees (Xvfb). One of its tests sets `CONTRAIL_ALWAYS_GL=1`, which sends the pictures through OpenGL even where no graphics card draws. `tests/kiosk/run.sh` does the same for the kiosk, in a container.
