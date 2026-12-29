# Contrail for Linux and Windows

A small window that sends a screen, a window, a part of the screen, a file or a link to a display, and can make this computer a display itself. It lives in the tray.

```bash
sudo apt install -y $(cat apps/desktop/packaging/linux/*-packages.txt apps/receiver-linux/packaging/*-packages.txt)
bun install && bun run --cwd apps/desktop build
cargo build --release -p contrail-desktop -p contrail-receiver
target/release/contrail
```

That is for this computer. What is handed to other people is built with `core/without-paths.sh cargo build ...` in place of `cargo build ...`, or it has the folders of whoever built it in it, and the scripts that make the packages refuse it.

On Windows it takes GStreamer from its own project, which `packaging/windows/get-gstreamer.ps1` fetches, and then the same `bun` and `cargo`. The packages have pages of their own: [Windows](packaging/windows/README.md), [Flatpak](packaging/flatpak/README.md), and `packaging/linux/build-deb.sh` makes the one for Debian and Ubuntu.

**"Send to Contrail" in the file manager** comes with the `.deb` for Nautilus, Nemo, Dolphin and Thunar. Nautilus, which Ubuntu has, only takes it through `python3-nautilus`. `apt` installs that along with the package, unless it is told to leave out what is recommended, and Nautilus reads it when it starts the next time (`nautilus -q`, or signing in again).

`contrail --help` says what it takes on the command line. A second start hands what it was given to the first.

| Folder | What is in it |
| --- | --- |
| `src/` | The app: windows, tray, keys, settings, and the display that it starts. Tauri 2 |
| `crates/fetch/` | What the installer for Windows gets GStreamer's libraries with |
| `crates/sender/` | Everything about sending, without a window. `examples/send.rs` runs it from a terminal, and tests use that |
| `ui/` | The pages in the window: TypeScript without a framework, on the web sender's stylesheet, icons and code field |
| `packaging/linux/` | The `.deb`, the menus of the file managers, and what they need |
| `packaging/flatpak/` | The Flatpak |
| `packaging/windows/` | The installer for Windows, with the list of every library in it |

## How it works

**The window is only a window.** WebKitGTK, which draws it on Linux, is built without WebRTC, so nothing that has to do with the protocol, the screen or the picture is in the page. `crates/sender` is one task that owns all of it. It tells the page the whole state every time something changes (`view.rs`), and the page asks for things by name (`src/bridge.rs`, `ui/src/bridge.ts`).

**The screen.** Where the desktop has the ScreenCast portal, as every Wayland desktop does, it asks what to share, and the picture comes through PipeWire. The desktop remembers the answer for a screen, so people are asked once. Desktops give no picture while nothing moves, so the last one is sent again four times a second (`media/still.rs`). An X11 desktop without the portal gets `ximagesrc` and a list of our own. On Windows it is `d3d11screencapturesrc` with Windows.Graphics.Capture, and the same list. A part of the screen is drawn on a still picture of it, so it does not matter whether the desktop says where its windows are.

**The sound** is the monitor of the default output, from the sound server, or the loopback of WASAPI on Windows. A computer without one sends the picture alone. It has a pipeline of its own, so when a sound server starts again or the speakers are pulled out, the picture goes on and the sound comes back.

**The picture** goes through the first encoder that works: NVENC, VA-API, Quick Sync, AMF or Media Foundation, and OpenH264 where there is none of them. Each has to encode three pictures before it is trusted, and one that fails in the middle of a cast is replaced by the next. Chips take no picture below a certain size, so a small window is enlarged for them. x264 is under the GPL, so it is not in the list. `webrtcbin` sends, `rtpgccbwe` tells the encoder what the network carries, and `media/pace.rs` spreads the packets of a large picture out, because the other end only has room for so many at once.

**The computer stays awake** while a display needs it: its screen too for a shared screen, and only itself for a file. The portal does that on Linux, and a power request on Windows (`powercfg /requests` lists it).

**A file** goes straight to a display on the same network, which reads it over HTTP at an address nobody can guess. When that does not work, or a relay is in between, it goes over the data channel.

**Being a display** is another program, `contrail-receiver`. On Linux it draws with GTK 4 and WebKitGTK 6.0, and Tauri with GTK 3 and WebKitGTK 4.1, and the two versions of GTK cannot be in one process. On Windows it has a window of its own, with the pages in WebView2 on a clear background and the video under them (`apps/receiver-linux/src/stage/windows.rs`). The app starts it, reads its status from its local API, and closes its input to end it, so it never outlives the app. It uses its usual settings, so it is the same display whichever way it is started. The site of the app is only its usual one (`--usual-relay`): one that `receiver.toml` names comes first.

**Without a tray**, as on GNOME without an extension, nobody could find a program that has no window. There it ends ten seconds after there is nothing left to do.

**On Windows** the app writes itself into the registry of the person (`src/system.rs`): `contrail://` links, "Send to Contrail" in the menu of files, and starting at sign-in when somebody wants that.

## Look at it

```bash
cd apps/desktop
bunx vite build --mode mock --outDir /tmp/ui && node ui/test/shots.mjs /tmp/ui /tmp/shots
```

This makes a picture of every state of the window, light and dark. `bun run dev` and `http://127.0.0.1:5274/?show=mirror` show one of them in a browser, against a make-believe app (`ui/src/mock.ts`).

## Test it

```bash
cargo test -p contrail-desktop -p contrail-sender
bun run --cwd apps/desktop test
cargo build -p contrail-desktop -p contrail-receiver && cargo build -p contrail-sender -p contrail-desktop --examples
cd e2e
bun src/desktop.ts               # sending, against a relay and a display without a screen
bun src/desktop-conformance.ts   # the conformance suite, as a sender
bun src/desktop-app.ts           # the app itself in Xvfb, pressed through WebDriver
bun src/desktop-windows.ts       # the same on Windows, on the desktop of the computer that runs it
bun src/across.ts                # from Windows to a Linux inside of it, on WSL 2
bun src/speakers.ts              # what comes out of the speakers of a display, on both systems
```

`desktop-windows.ts` moves the mouse and presses keys, so it is for a computer that nobody uses. From Linux, `cargo clippy --target x86_64-pc-windows-gnu` with mingw and `PKG_CONFIG_ALLOW_CROSS=1` finds most mistakes in the Windows part without a Windows.

`desktop-app.ts` needs `xvfb openbox dbus xdotool webkit2gtk-driver`, and `desktop.ts` needs `pipewire wireplumber pipewire-pulse pulseaudio-utils` for the sound and for the portal, which `crates/sender/examples/portal.rs` stands in for. `examples/tray.rs` does the same for a panel with a tray, and `crates/sender/examples/send/stand_in.rs` for an encoder on a graphics card, with its limits and its failures. A test whose programs are missing is left out, and says so. The pictures that are sent have the time drawn into them, and it reads that back from what the display decoded.

## What needs real hardware

The app has only run on hosted computers so far, without a graphics card, a second screen or a Wi-Fi between the two ends. To check, with a display on another computer in the same network:

- **The encoder of a graphics card.** Start `contrail` from a terminal and share the screen. The line `sharing` names the encoder, and it should not be `openh264enc`. Only Media Foundation has been seen at work so far, as `mfh264enc` on a computer without a card. In the tests a stand-in takes the place of a card, with its limits and its failures. Try an NVIDIA, an AMD and an Intel card, and a window that is only a few centimetres high.
- **A real Wayland desktop.** On GNOME, KDE and one more: the desktop asks once what to share, the shared window can be moved and hidden, and the key that stops sharing works. The tests ask a stand-in for the portal, with a real PipeWire behind it.
- **Several screens**, also with different scales. Share each of them, a window that goes from one to the other, and a part of the second one.
- **HDR.** Switch it on in Windows and share the screen. The colours should be about right on a display without HDR. Nothing here was made for it.
- **A Wi-Fi.** Share a film with its sound for ten minutes. The picture keeps up with the hand, and lips and voice agree.
- **Windows 11 on an Intel or AMD processor.** The installer ran on Windows Server 2025, and on Windows 11 on ARM only.
- **An evening as a display**, on a computer with a screen: the sky moves without a stutter, and the computer does not go to sleep.

**How late the picture is.** Half of all pictures are at most this late, from the moment when a browser draws the time into one until the display has decoded it, at 1280 by 720 and 30 pictures a second:

| From | To | |
| --- | --- | --- |
| Linux, an X11 desktop | The same computer | 11 ms |
| Linux, through the portal and PipeWire | The same computer | 19 ms |
| Windows | The same computer | 42 ms |
| Windows | Linux in WSL 2 on that computer | 46 ms |

That is with the encoder in software, on GitHub's machines on 28 December 2026. A Wi-Fi and the television come on top of it.
