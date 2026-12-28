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

What it prints has the maker, the model and the version of the device in it, and for AirPlay the names of the last requests when something fails. There are no names, addresses or anything else about you or your network in it. Please pass it on as it is, whether it worked or not. For Google Cast, add the firmware version, which the Google Home app shows. A row in the table above is just as good.
