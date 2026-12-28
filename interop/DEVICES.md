# Google Cast devices that were tried

None yet. Everything so far ran against a stand-in and against the reference receiver of Open Screen.

| Device | Firmware | Links | Files | Live screen | When, and with which version |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

## Try yours

You need [Rust](https://rustup.rs), and the computer on the same network as the device.

```bash
cargo run --release -p contrail-send
```

lists what it finds. Then, with nothing playing:

```bash
cargo run --release -p contrail-send -- check --on "Living room"
```

It plays a film of ten seconds, pauses it, goes to another place in it, changes the volume by a little and back, and then shows a live screen twice for twelve seconds, in two codecs. Each time you should see a number that counts up while a line crosses the picture, and hear a beep once a second. It asks you whether you did.

If the device is not in the list, give its address, which is in its settings: `--on 192.168.1.20`.

What it prints has the model of the device in it, and no names, addresses or anything else about you or your network. Please pass it on with the firmware version, which the Google Home app shows, whether it worked or not. A row in the table above is just as good.
