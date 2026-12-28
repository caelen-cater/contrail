# The installer for Windows

One file of about 30 MB for Windows 10 and 11 on 64-bit Intel and AMD. Windows 11 on ARM runs it too. It installs for one person, asks nothing and needs no administrator. It holds the app, the display that the app starts, and the libraries they need.

```powershell
apps\desktop\packaging\windows\get-gstreamer.ps1 C:\gstreamer    # once, and set what it prints
bun install; bun run --cwd apps/desktop build
cargo build --release -p contrail-desktop -p contrail-receiver
apps\desktop\packaging\windows\build-installer.ps1 dist
```

It takes Visual Studio's C++ tools, Rust, Bun, Git and [NSIS](https://nsis.sourceforge.io) 3.

| File | What it does |
| --- | --- |
| `get-gstreamer.ps1` | Fetches GStreamer from its own project, checks its hash, and installs it |
| `libraries.ts` | Which plugins go in, what for, and the licence and source of every library |
| `stage.ts`, `pe.ts` | Put the files together. They read out of each file which others it needs, and stop at one that `libraries.ts` does not have |
| `installer.nsi`, `window.nsh` | The installer and its window |
| `try-installer.ps1` | Installs it, looks at it, installs it over itself, and takes it away. For a computer that has never seen it. GitHub does this on Windows Server 2025 and on Windows 11, and has the installed programs show things on each other |

`Contrail-0.1.0-setup.exe /S` installs without a window. `/D=C:\Some folder` as the last words says where.

## What it changes

Everything is in the part of Windows that belongs to the person:

- The programs are in `%LOCALAPPDATA%\Programs\Contrail`, with a shortcut in the Start menu.
- `contrail --register` makes the app open `contrail://` links and puts "Send to Contrail" into the menu of videos, pictures and music. On Windows 11 it is under "Show more options": only signed packages may stand in the short menu.
- Settings are in `%APPDATA%\Contrail`, and keys and known displays in `%LOCALAPPDATA%\Contrail`. The uninstaller asks before it takes them away, and keeps them when it runs without a window.

**The firewall of Windows asks at the first start** whether networks may reach Contrail, because the app listens for displays nearby. After "Allow", displays on the network come up by themselves, files go straight to them, and others nearby find this computer when it is a display. After "Cancel", a code should still lead to every display, through the site, which was not tried. An installer that needs no administrator cannot answer this in advance. Finding displays through Windows' own service (`DnsServiceBrowse`) would put the question off until it is needed, and is not built.

## Licences

GStreamer, FFmpeg, GLib and a few others are under the LGPL. They are in the installer as files of their own, unchanged, which anyone may replace, and `Licences.txt` next to the program names each with its licence and its source. There is nothing under the GPL: x264 and the plugins that need it are left out. FFmpeg comes from GStreamer's build, which leaves the GPL parts out, and says so itself (`avutil_license`).

H.264 and AAC are covered by patents in some countries. Windows and graphics cards bring their own licence for them, and OpenH264 and FFmpeg out of this installer do not. Whoever publishes the installer should know that.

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

It signs both programs, the uninstaller and the installer. This was tried with a stand-in for the command and never with a real certificate. Check it with `Get-AuthenticodeSignature`. In GitHub Actions the service's credentials belong into the repository's secrets, and the job may only run on `main` and on tags.
