# The installer for Windows

One file of about 10 MB for Windows 10 and 11 on 64-bit Intel and AMD. Windows 11 on ARM runs it too. It installs for one person, asks nothing and needs no administrator. It holds the app and the display that the app starts. While it installs it fetches the libraries that they need, 28 MB, so it takes the internet.

```powershell
apps\desktop\packaging\windows\get-gstreamer.ps1 C:\gstreamer    # once, and set what it prints
bun install; bun run --cwd apps/desktop build
bash core/without-paths.sh cargo build --release -p contrail-desktop -p contrail-receiver -p contrail-fetch
apps\desktop\packaging\windows\build-installer.ps1 dist
```

It takes Visual Studio's C++ tools, Rust, Bun, Git and [NSIS](https://nsis.sourceforge.io) 3.

| File | What it does |
| --- | --- |
| `get-gstreamer.ps1` | Fetches GStreamer from its own project to build with, checks its hash, and installs it |
| `libraries.ts` | Which plugins the programs use, what for, and the version, licence and source of every library |
| `wheels.ts` | Where GStreamer's project publishes the libraries themselves, and their hashes |
| `stage.ts`, `pe.ts` | Put the files together, and write the list of what is to be fetched. They read out of each file which others it needs, and stop at one that `libraries.ts` does not have |
| `../../crates/fetch` | The program in the installer that fetches what is on that list, and checks it |
| `installer.nsi`, `window.nsh` | The installer and its window |
| `try-installer.ps1` | Installs it, looks at it, installs it over itself, and takes it away. For a computer that has never seen it. GitHub does this on Windows Server 2025 and on Windows 11, and has the installed programs show things on each other |

`Contrail-0.1.0-setup.exe /S` installs without a window. `/D=C:\Some folder` as the last words says where. It ends with 0, with 3 when it could not get the libraries (`%TEMP%\Contrail-setup.log` says why), or with 4 when a Contrail that is running does not end. In both cases nothing has been changed.

A new version of GStreamer takes three steps: the version and the hash in `get-gstreamer.ps1`, the addresses and hashes in `wheels.ts` (they are on PyPI, under `gstreamer-libs`, `gstreamer-plugins`, `gstreamer-plugins-libs` and `gstreamer-plugins-restricted`), and the versions in `libraries.ts`, which are in the [recipes of GStreamer's build](https://gitlab.freedesktop.org/gstreamer/cerbero).

## What it changes

Everything is in the part of Windows that belongs to the person:

- The programs are in `%LOCALAPPDATA%\Programs\Contrail`, with a shortcut in the Start menu.
- `contrail --register` makes the app open `contrail://` links and puts "Send to Contrail" into the menu of videos, pictures and music. On Windows 11 it is under "Show more options": only signed packages may stand in the short menu.
- Settings are in `%APPDATA%\Contrail`, and keys and known displays in `%LOCALAPPDATA%\Contrail`. The uninstaller asks before it takes them away, and keeps them when it runs without a window.
- The pages in the windows are drawn by a browser, which keeps a profile for each program: `%LOCALAPPDATA%\sh.contrail.Desktop` for the app, and `%LOCALAPPDATA%\Contrail\Browser` for the display, with the cookies of pages that it has shown. The uninstaller always takes both away.

**The firewall of Windows asks at the first start** whether networks may reach Contrail, because the app listens for displays nearby. After "Allow", displays on the network come up by themselves, files go straight to them, and others nearby find this computer when it is a display. After "Cancel", a code should still lead to every display, through the site, which was not tried. An installer that needs no administrator cannot answer this in advance. Finding displays through Windows' own service (`DnsServiceBrowse`) would put the question off until it is needed, and is not built.

## Licences

**Nothing under the LGPL or the GPL is in the installer.** GStreamer, FFmpeg, GLib and a few others are under the LGPL. The installer fetches them from the packages that GStreamer's project publishes on PyPI, on the computer of the person who installs, and checks each file against the hash that it had when we built ours. They are files of their own next to the program, unchanged, and anyone may replace them. `Licences.txt` names each with its version, its licence and the archive of its source.

An installer with everything in it would work without the internet. The LGPL allows that if it is done as `Licences.txt` does it, and offers the sources for as long as the installer is offered. The project hands out nothing under that licence so far, so that is a decision for its owner.

There is nothing under the GPL on the list: x264 and the plugins that need it are left out. FFmpeg comes from GStreamer's build, which leaves the GPL parts out, and says so itself (`avutil_license`). `stage.ts` checks both in the files.

H.264 and AAC are covered by patents in some countries. Windows and graphics cards bring their own licence for them, and OpenH264 and FFmpeg as GStreamer builds them do not. Whoever publishes the installer should know that.

## Signing

Nothing is signed yet, so SmartScreen says "Windows protected your PC" when somebody opens the installer, and people have to press "More info" and "Run anyway".

It takes a certificate for signing code, in the name of a person or a company. Certificates are only given out on hardware or in a service now, not as a file. Ways to get one:

- Azure Artifact Signing (it was called Trusted Signing): a monthly fee, and Microsoft checks who you are.
- A certificate of DigiCert, Sectigo, SSL.com or another one that Windows trusts, with a USB key or their own service.
- SignPath Foundation signs open source projects without a fee, in its own name.

SmartScreen still warns about a new certificate until enough people have installed something with it.

Then set `CONTRAIL_SIGN` to a command that signs the file whose name comes after it, and run `build-installer.ps1`:

```powershell
$env:CONTRAIL_SIGN = 'signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /a'
```

It signs the programs, the uninstaller and the installer. This was tried with a stand-in for the command and never with a real certificate. Check it with `Get-AuthenticodeSignature`. In GitHub Actions the service's credentials belong into the repository's secrets, and the job may only run on `main` and on tags.
