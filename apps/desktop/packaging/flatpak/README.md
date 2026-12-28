# The Flatpak

```bash
bun install && bun run --cwd apps/desktop build
apps/desktop/packaging/flatpak/build.sh dist
flatpak install --user dist/Contrail-0.1.0-x86_64.flatpak
```

GTK, WebKit and GStreamer come with GNOME's runtime. It has no free encoder for H.264, so OpenH264 and its plugin are in the package next to our own programs. Both are under BSD-2-Clause. `try-flatpak.sh` installs it on a computer that has never seen it, and has it show a picture on a display.

What is different in the sandbox:

- The desktop asks what to share. An X11 desktop without a portal cannot share its screen, because the runtime has no plugin for that.
- It takes `xdg-dbus-proxy` 0.1.6 or newer, which everything after 2024 has. Ubuntu 24.04 has 0.1.5: nothing gets through it to the portals, so the screen cannot be shared and there is no icon in the tray. The `.deb` is for that one.
- "Start with the computer" asks the desktop, which may ask the person.
- File managers have no "Send to Contrail". "Open with Contrail" is there, and dropping a file onto the window works.
- Being a display uses the same port, 27272, so not next to a `contrail-receiver` from another package.

**For Flathub** this is not enough yet. It builds without a network, so the crates have to be listed as sources (`flatpak-cargo-generator.py Cargo.lock`), and so do the npm packages of the pages, or the pages have to come from a release. The app's id begins with `sh.contrail`, so Flathub asks for a file on `https://contrail.sh` to see that it is ours. It takes a GitHub account to open the request.
