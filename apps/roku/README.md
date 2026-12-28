# Contrail for Roku

A Roku channel that turns a television into a display people can share to. It shows a code and a QR code, asks with the remote before someone new gets in, and plays videos, music and pictures from a link.

**It has not been on a real Roku yet.** Everything below that says "tested" was tested in a simulator on a computer. If you have a Roku, [try it](#try-it-on-your-roku) and tell us what happens. It takes about fifteen minutes.

## What it can and cannot do

| | |
| --- | --- |
| Links to videos (MP4, HLS, DASH), music and pictures | Yes |
| Files from a phone or a computer | From Contrail apps that can hand out a file on the same network. Not from a browser |
| Your screen or your camera | No. A Roku has nothing that can show a live picture from a browser or an app |
| Netflix, Disney+ and other protected video | No. Their makers do not let it leave their own apps. Use their channel on the Roku |
| The volume | No. On a Roku, a channel may not change it. Use the remote |

Three things are good to know:

- **The channel has to be open.** Roku does not allow an app to start a channel on somebody's television, so Contrail does not try. Open the channel first, then share.
- **Roku's screensaver covers the channel** after some minutes without a key. Casting while it is on has not been tried. You can switch it off in the Roku's settings, under Theme, Screensavers.
- **Roku OS 16 or later** can connect to contrail.sh, or to an address of your own. Before that, a Roku can only be found on its own network, by the Contrail apps. The version is in the Roku's settings, under System, About.

## Try it on your Roku

You need a Roku, its remote, and a computer in the same network. You do not need to pay for anything.

### 1. Get the channel

Open the [latest run of the Roku workflow](https://github.com/caelen-cater/contrail/actions/workflows/roku.yml?query=branch%3Amain+is%3Asuccess), click the run at the top, and download **contrail-roku** under Artifacts. You have to be signed in to GitHub for that. What you get is a zip file **with the channel's zip file in it**: unpack it once, and keep `contrail-roku.zip`.

Or make it yourself, with [Bun](https://bun.sh) and Node 22:

```bash
cd apps/roku
bun install
bun run package        # writes dist/contrail-roku.zip
```

### 2. Switch on developer mode

This is a normal part of every Roku, and you can switch it off again.

1. On the remote, press **Home** three times, **Up** twice, then **Right, Left, Right, Left, Right**. Take your time, but do not stop for long.
2. A page called Developer Settings comes up. **Write down the address** on it. It looks like `http://192.168.1.23`.
3. Choose **Enable installer and restart**, and agree to the licence.
4. Choose a password. You need it in a minute. The Roku then restarts.

If nothing comes up, press Home, wait a few seconds and try again.

### 3. Install the channel

1. On the computer, open the address from before in a browser.
2. The user name is `rokudev`, and the password is the one you have chosen.
3. Click **Upload**, choose `contrail-roku.zip`, then click **Install with zip**.

Contrail starts on the television. Later it is at the end of the Roku's home screen.

A Roku keeps one channel that was installed this way. Installing another one replaces it.

### 4. Check that the Roku calculates correctly

All encryption is done by the channel itself, and it only works if a Roku handles large numbers the way it is documented.

1. Press **OK**, go down to **Check this Roku** and press **OK**.
2. After a few seconds you see how long each part takes. Someone new has to wait for about three key exchanges and one signature check.

If the home screen says **This won't work**, a shorter check at the start has failed. The channel then connects to nobody, on purpose. Please open an issue with the model.

The same numbers as text, for an issue:

```bash
curl -d '' "http://192.168.1.23:8060/launch/dev?check=1"
nc 192.168.1.23 8085          # or: telnet 192.168.1.23 8085
```

### 5. Share something

`contrail.sh` may not be up yet when you read this. You can [run your own](../../README.md) on the computer, and tell the Roku its address: press **OK**, then **Address**.

1. On a phone, scan the QR code. Or go to the address on the screen and type the code.
2. Choose **Link**, and give it the address of a video, for example `https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`.
3. The Roku asks about you. Press **OK** on **Allow**.
4. Pause it, move it, stop it from the phone. **Back** on the remote ends it as well.

What we would like to know: which step went wrong, the model and the version of the Roku, how smooth the home screen is, and what port 8085 said.

### 6. Take it off again

On the page from step 3, click **Delete**. The keys from step 2 lead to a page where developer mode can be switched off.

## Where things are

| Folder | What it is |
| --- | --- |
| `channel/` | The channel, exactly as it goes into the package |
| `channel/source/crypto/` | X25519, Ed25519, ristretto255 and ChaCha20-Poly1305 in BrightScript |
| `channel/source/protocol/` | What the messages look like: encodings, addresses, codes, handshakes |
| `channel/source/receiver/` | The state machine of a receiver. It does no input or output: it is told what happened, and says what to do |
| `channel/source/net/` | The WebSocket server for the local network, and the announcement by multicast DNS |
| `channel/source/picture/` | The QR code, made on the device as a small PNG |
| `channel/components/` | What people see, and `ReceiverTask`, which runs the receiver on a thread of its own |
| `test/` | The tests, and the simulator that they run in |
| `tools/` | Make the pictures, the fonts and the package |

The cost of a handshake is a [decision](../../docs/DECISIONS.md#roku), as is everything else that may look odd here.

## Tests

```bash
bun install && (cd ../.. && bun install)
bun run lint                  # BrighterScript's checker, with bslint
bun run vectors               # every test vector of spec/ that a receiver needs
node test/conformance.mjs     # the conformance suite against the protocol code. --slow for all of it
bun run test                  # arithmetic, pictures, and casts to the whole channel in a simulator
node --require ./test/buffers.cjs test/gallery.mjs pictures     # a picture of every screen
```

There is no Roku in these tests. The channel runs in [brs-engine](https://github.com/lvcabral/brs-engine), an open source interpreter and simulator. What is real, and what stands in for something:

| Test | Real | A stand-in |
| --- | --- | --- |
| `vectors` | All arithmetic and encodings, in BrightScript | The interpreter. `arithmetic.test.mjs` holds its numbers against what Roku documents |
| `conformance.mjs` | The protocol code, in BrightScript | The arithmetic (`standins.mjs`, for speed), the sockets, the clock and the player (`receiver.mjs`) |
| `channel.test.mjs` | The whole channel with its own arithmetic, its threads and its sockets, a real relay, and the QR code read off the screen | The player: it says "playing" without playing anything (`simulator.mjs`) |
| `settings.test.mjs` | The settings, with the keys of the remote | The answers of the weather service |
| `week.test.mjs` | The protocol code, for a week on the home screen | The arithmetic, the relay and the clock |
| `stage.test.mjs` | How a picture is shown | The orders, which come from the test |
| `announce.test.mjs` | Every message to the network, checked with another implementation | There is no socket in it |
| `sender.mjs` (by hand) | The web sender in Chromium, a relay, the whole channel | The player |

So nobody has seen a video in it. That, the speed, how smooth it is, and multicast on a real Roku are what a real one has to show.

## Change the pictures

The skies are pictures of the sky of the [Linux receiver](../receiver-linux/ui/README.md), taken at nineteen moments. The colours come from `design/tokens.json`. After a change to one of them:

```bash
PLAYWRIGHT=<a folder with playwright in its node_modules>/ node tools/sky.mjs
PLAYWRIGHT=<the same>/ node tools/pictures.mjs
python3 tools/fonts.py        # needs fonttools and brotli
```

## Before it can be in Roku's store

Someone with a Roku developer account has to do these:

- Try it on real devices, among them the slowest one that is still sold.
- Run Roku's Static Channel Analysis on the package, on the developer dashboard.
- Go through Roku's certification checklist. The channel was built to it: a package under 4 MB, a splash screen in the manifest, Back leaves from the home screen, nothing on the options key during a video. Nobody has checked it on a device.
- Have pictures and texts for the store page.

## Licences

The channel is Apache-2.0. The typeface is a cut of Mona Sans (SIL Open Font License), whose licence is in `channel/fonts`. Weather data comes from [Open-Meteo](https://open-meteo.com) (CC BY 4.0). The tools for tests are not in the package.
