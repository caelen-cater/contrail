# Contrail on a Raspberry Pi or a small computer

This turns a Raspberry Pi, or any small Debian computer, into a display that people can share to. It starts with the computer, fills the screen, and needs no desktop, keyboard or mouse.

It runs on **Raspberry Pi OS Lite (64-bit)** or **Debian 13** without a desktop. A Raspberry Pi Zero 2 W is enough for casts up to 1080p at 30 frames a second. On a computer with a desktop, use the normal receiver instead.

> It has been tested on a PC: on Debian 13 in a container, and with the packages of Raspberry Pi OS on an emulated processor. It has not run on a real Raspberry Pi yet. [What still has to be checked](#not-tested-on-real-hardware-yet) lists what that leaves open and how to check it.

## Set it up

1. **Flash.** In [Raspberry Pi Imager](https://www.raspberrypi.com/software/), choose *Raspberry Pi OS (other)*, *Raspberry Pi OS Lite (64-bit)*, the version based on Debian 13 (trixie). In its settings, fill in the Wi-Fi, a user name and password, and turn SSH on. Put the card in the Pi, connect the television, and give it power.

2. **Get the files.** There are no releases yet, so [build the archive](#build-it) on a PC with Docker: `contrail-receiver-arm64.tar.gz` for a Pi, `contrail-receiver-amd64.tar.gz` for a PC. Copy it over and unpack it:

   ```
   scp dist/contrail-receiver-arm64.tar.gz pi@raspberrypi.local:
   ssh pi@raspberrypi.local
   tar xzf contrail-receiver-arm64.tar.gz
   cd contrail-receiver-arm64
   ```

3. **Install.** The display needs a relay, the small server that helps others find it. Without another word it uses the one at contrail.sh:

   ```
   sudo ./install.sh --name "Kitchen TV"
   ```

   For [a relay of your own](../../../relay/bun), add its address: `--relay 192.168.1.5:8443`.

   The screen goes black for a few seconds, and then shows the code.

`--home "https://example.org/board"` shows a page of your own instead, with a small code in a corner.

## Change settings

There is a page for settings at `http://<name of the Pi>:27272`. It asks for a key:

```
sudo -Hu contrail contrail-receiver key
```

The same works from the command line. The receiver runs as the user `contrail`, so commands do too:

```
sudo -Hu contrail contrail-receiver status
sudo -Hu contrail contrail-receiver set name "Meeting room"
sudo -Hu contrail contrail-receiver set relay 192.168.1.5:8443
sudo -Hu contrail contrail-receiver set home.url "https://example.org/board"
sudo -Hu contrail contrail-receiver set home.url ""
sudo -Hu contrail contrail-receiver set place "Chicago"
sudo -Hu contrail contrail-receiver set home.weather detailed
sudo -Hu contrail contrail-receiver set home.show_name off
```

The place is for the weather on the home screen. [The receiver's README](../README.md#the-weather-and-the-clock) says what that tells whom, and lists what else the home screen can show or hide: `home.show_name`, `home.show_clock`, `home.show_date`, `home.weather`, `home.card` and `home.view`.

A new relay takes effect after `sudo systemctl restart contrail-kiosk`. The settings file, with every setting explained, is `/var/lib/contrail/.config/contrail/receiver.toml`.

## More than one display

Every display has an identity of its own, which it makes when it starts for the first time. So copy a card before that, or make each copy a display of its own:

```
sudo systemctl stop contrail-kiosk
sudo rm -r /var/lib/contrail/.local/state/contrail
sudo -Hu contrail contrail-receiver set name "Room 2"
sudo systemctl start contrail-kiosk
```

It then has a new key for its settings page, and has forgotten the devices it remembered.

## Update

Unpack the new version and run `sudo ./install.sh` again. Settings and remembered devices stay.

## Is it healthy?

```
systemctl status contrail-kiosk              # is it on
journalctl -b -t contrail -t cog -n 50       # what the receiver and the page said last
systemctl status user-$(id -u contrail).slice | grep Memory
free -m                                      # "available" should stay above 60 or so
vcgencmd measure_temp                        # a Pi slows down from 80 °C
vcgencmd get_throttled                       # throttled=0x0 means: never too hot, always enough power
```

`throttled` with any other value usually means a weak power supply.

If the page on the display crashes, it comes back within a few seconds, and a cast goes on meanwhile. When the memory runs out, the page is what has to go first.

### When memory is short

A Pi Zero 2 W has 512 MB, and the web page takes most of it. In this order:

- Keep the home screen on `board`, which is the default there. `sky` takes about 20 MB more, with the finished pictures that a Pi shows.
- With a page of your own, prefer a simple one. A heavy dashboard may not fit.
- Set the display to 720p, see below. Pages then take a good part less.
- See how much is set aside for video: `grep Cma /proc/meminfo`. If `CmaTotal` is 256 MB or more, change `dtoverlay=vc4-kms-v3d` in `/boot/firmware/config.txt` to `dtoverlay=vc4-kms-v3d,cma-128` and restart.

## The remote of the television

Many televisions pass the arrows, OK and Back of their own remote on to the Pi. It is called HDMI-CEC, and televisions have their own names for it, such as Anynet+, Bravia Sync or Simplink. It has to be on in the television's settings.

The installer sets it up. With it, someone new can be let in with the remote. Without any keys, the display shows a number to type on the phone or laptop instead.

To try it, press a few arrows and look:

```
systemctl status 'contrail-cec@*'         # did it find an adapter
sudo cec-ctl -d /dev/cec0                 # "Logical Address" should not be 15
sudo ir-keytable -t -s rc0                # shows what arrives, end with Ctrl+C
```

`--no-cec` leaves the remote alone. Don't run Kodi, `cec-client` or anything else that uses the adapter next to this.

## AirPlay

An iPhone, iPad or Mac can show its screen here with UxPlay, which you install yourself:

```
sudo apt install uxplay
sudo -Hu contrail contrail-receiver set airplay.enabled on
sudo -Hu contrail contrail-receiver status            # with the code that it asks for
```

[`interop/README.md`](../../../interop/README.md#from-apples-devices-to-a-contrail-display) explains it. Nobody has tried it on a Raspberry Pi yet. Every picture passes through two programs, so expect it to need a Pi 4 or 5. UxPlay's own notes say how to use the decoder of a Pi: `arguments = ["-v4l2"]` under `[airplay]` in the settings file.

## The display

What is in `/etc/contrail/labwc` is yours to change, and stays when you update. After a change: `sudo systemctl restart contrail-kiosk`.

**Resolution or rotation.** `sudo apt install wlr-randr`, and make `/etc/contrail/labwc/autostart`:

```
wlr-randr --output HDMI-A-1 --mode 1280x720
```

`--transform 90` turns the picture for a display on its side. `HDMI-A-1` is the first HDMI port. The names of all ports are in `/sys/class/drm`.

**The picture is gone after the television was off.** Some televisions disappear completely when they are off. The receiver waits for them and comes back. If yours does not, make the Pi believe that it is always there: add ` video=HDMI-A-1:1920x1080M@60D` to the end of the one line in `/boot/firmware/cmdline.txt`.

**A pointer.** It is hidden. To have it back, for a page with buttons, remove the two `XCURSOR` lines from `environment`.

**Another keyboard.** Add a line such as `XKB_DEFAULT_LAYOUT=de` to `environment`.

**Letters that show as boxes.** Names in Chinese, Japanese or Korean need `sudo apt install fonts-noto-cjk`, and emoji `fonts-noto-color-emoji`.

## When something is wrong

| What you see | What to try |
| --- | --- |
| The display's own home screen, and "Your own page did not load" | Its server does not answer, or has a certificate that this computer does not trust. The page appears by itself once it does |
| "Waiting for" and an address | The same, for a page that was put on the display for a while |
| "This display is a copy of another one" | Its card was copied. See [More than one display](#more-than-one-display) |
| "No connection right now" | The relay cannot be reached: is it on, and is the address right? `sudo -Hu contrail contrail-receiver status` shows the address |
| A text console instead of Contrail | `journalctl -b -t contrail`. If labwc could not open the display, a desktop may be running already |
| Mirroring stutters | Use 5 GHz Wi-Fi or a cable where the Pi has one. On a Zero 2 W, `sudo iw wlan0 set power_save off` often helps |
| Video without sound | `sudo -Hu contrail aplay -l` should list the HDMI output |
| Your own page needs a login | Connect a keyboard, sign in once. It is remembered over a restart |

Options for the browser, such as `--ignore-tls-errors` for a page with a certificate of its own making, go in the variable `CONTRAIL_COG_OPTIONS`:

```
sudo systemctl edit contrail-kiosk
```

```
[Service]
Environment=CONTRAIL_COG_OPTIONS=--ignore-tls-errors
```

`cog --help-all` lists them.

## Take it off

```
sudo ./install.sh --remove
```

This removes the program, its user, the settings and the remembered devices.

## How it fits together

```
systemd ── contrail-kiosk.service ── labwc ── contrail-receiver ─┬─ cog       the page
                                                                 ├─ GStreamer the video
                                                                 └─ overlay   code, prompt, curtain
```

- `labwc` is the compositor. It gets the display from a login session on the first console, so nothing runs as root.
- `cog` shows one page, ours or yours, in a sandbox. The receiver starts it, changes its page and brings it back.
- The video lies above the page on a surface of the receiver. The decoder's buffers go to labwc as they are, and labwc can hand them to the display.
- The overlay draws the code, the approval prompt and the black curtain over other people's pages and over casts. It draws only when something changes.

| Here | Goes to |
| --- | --- |
| `systemd/`, `pam/` | the service and its login session |
| `labwc/` | `/etc/contrail/labwc`, the compositor's settings |
| `cursor/` | an empty pointer, made by `cursor/build.py` |
| `cec/` | the remote: a udev rule, a script, and the unit `contrail-cec@.service` |
| `Dockerfile` | builds the archives |

## Build it

With Docker, on any PC, from the root of the repository:

```
docker buildx build -f apps/receiver-linux/packaging/Dockerfile --platform linux/arm64 --output dist .
```

This makes `dist/contrail-receiver-arm64.tar.gz`. `linux/amd64` makes the one for PCs. Building on the Pi itself is possible on a Pi 4 or 5, not on a Zero 2 W:

```
sudo apt install libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libgstreamer-plugins-bad1.0-dev libwayland-dev libxkbcommon-dev
cargo build --release -p contrail-receiver --no-default-features --features airplay,kiosk
sudo apps/receiver-linux/packaging/install.sh --binary target/release/contrail-receiver
```

`tests/kiosk/run.sh` runs the whole kiosk in a container and looks at what it shows.

## Not tested on real hardware yet

Please report what you find.

| What | How to check | What it should be |
| --- | --- | --- |
| The installer on Raspberry Pi OS | Follow the steps above on a fresh card | The code is on the display, also after `sudo reboot` |
| Hardware decoding | `journalctl -b -t contrail \| grep "can decode"` | `h264 (v4l2h264dec)` |
| Video goes to the display without being copied | During a cast at 1080p: `top`, and `sudo grep -A12 "^plane" /sys/kernel/debug/dri/*/state` | `contrail-receiver` well under half of one core. One plane has the format `NV12` or `YU12`. If all planes have `XR24` or `AR24`, labwc draws the video with the GPU, which costs memory bandwidth |
| The same with the code or a prompt on top | Set `overlay.during_cast` to `true`, cast at 1080p for ten minutes | No stutter. Here the GPU has to draw, which is the most a Zero 2 W has to do |
| Memory on 512 MB | `free -m` with each home screen, with your own page, and during a cast | `available` above 60 MB, and `zramctl` not growing all the time |
| Temperature | `vcgencmd measure_temp` after an hour of casting, in its case and behind the television | Under 80 °C |
| Remote | See [above](#the-remote-of-the-television). Then let someone new cast, and answer with the arrows and OK | The buttons react, and "Use a remote or a keyboard" is gone after the first key |
| Sound over HDMI | Cast a video with sound | Sound, and in time with the picture |
| Television off and on | Turn it off for a minute, during a cast and without one | Everything comes back by itself |
| The curtain over your own page | Start and end a cast | It moves evenly in and out, in about half a second |
