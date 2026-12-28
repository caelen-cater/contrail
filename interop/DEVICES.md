# Google Cast and AirPlay devices that were tried

None yet. Everything so far ran against stand-ins, and live screens on Google Cast also against the reference receiver of Open Screen.

| Device | Version | Links | Files | Live screen | When, and with which version of ours |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

What others have reported about the same ways of doing it is in [`README.md`](README.md#can-other-systems-show-their-screen). It is not in this table, because it was not our program.

## Try yours

You need [Rust](https://rustup.rs), and the computer on the same network as the device.

```bash
cargo run --release -p contrail-send
```

lists what it finds. Then, with nothing playing:

```bash
cargo run --release -p contrail-send -- check --on "Living room"
```

An Apple TV shows a code the first time. Type it, and press Enter. A device with a password gets it with `--code`.

It plays a film of ten seconds, pauses it, goes to another place in it, changes the volume by a little and back, and then shows a live screen for twelve seconds, on Google Cast twice, in two codecs. Each time you should see a number that counts up while a line crosses the picture, and hear a beep once a second. It asks you whether you did.

If the device is not in the list, give its address, which is in its settings: `--on 192.168.1.20`. A device that only takes the people in its Apple Home has to let in everybody on the same network first: in the Home app, under Home Settings, Speakers & TV.

### A firewall on this computer

The device fetches the film from this computer, and an AirPlay device asks it for the time first. If the check says that the display did not get through to this computer, it is not the device's fault, and does not belong in the table.

- **Windows** asks the first time. Allow `contrail-send` on private networks. If you said no then, it is under Windows Security, Firewall & network protection, Allow an app through firewall.
- **macOS** asks too. If you said no then, it is in System Settings under Network, Firewall, Options.
- **Linux** asks nothing. With `ufw`, let in the device by its address: `sudo ufw allow from 192.168.1.20`. With `firewalld`: `sudo firewall-cmd --zone=trusted --add-source=192.168.1.20`, which lasts until the next start.

A firewall can also keep the list empty. `--on` with the address of the device goes past that.

### The report

What it prints has the maker, the model and the version of the device in it, and for AirPlay the names of the last requests when something fails. There are no names, addresses or anything else about you or your network in it. Please pass it on as it is, whether it worked or not. For Google Cast, add the firmware version, which the Google Home app shows. A row in the table above is just as good.

# Apple devices that showed their screen on a Contrail display

None yet. With UxPlay 1.68 on Ubuntu 24.04, `tvpipe` stood in for a phone.

| Device | iOS, iPadOS or macOS | UxPlay | Display | How it went |
| --- | --- | --- | --- | --- |
| | | | | |

## Try yours

The display has to run Ubuntu 24.04, Debian 13 or something as new, with the phone on the same network.

```bash
sudo apt install uxplay
contrail-receiver set airplay.enabled on
contrail-receiver status
```

The last line of the status says whether the display is in the list, and the code. On an iPhone, open Control Centre, tap Screen Mirroring, pick the display and type the code.

1. The phone's screen fades in on the display. Turn the phone on its side.
2. Play a video with sound. The sound comes from the display.
3. Stop mirroring. The home screen is back within a few seconds.
4. Start again, which should need no code this time. Then share something from [the web page](../apps/web) or an app: it asks whether to replace "AirPlay", and the phone is disconnected when you say yes.
5. End that. The display is back in the phone's list.

Please say which of these worked, with the version of iOS and the output of `uxplay -v`. If the phone does not find the display at all, `avahi-browse -t _airplay._tcp` on another computer says whether it is the network.
