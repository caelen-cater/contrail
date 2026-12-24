# The overlay's fonts

The kiosk overlay (`src/stage/kiosk`) draws its own text over the video, and looks like the page does
(`ui/lib/shared.css`). It cannot read the web fonts in `design/fonts`, so `build.py` cuts what it needs
out of `design/fonts/mona-sans.woff2`.

| File | Family | Weight | Width | Optical size | For |
|---|---|---|---|---|---|
| `contrail-regular.ttf` | Contrail Regular | 430 | 100 | 44 | sentences |
| `contrail-medium.ttf` | Contrail Medium | 560 | 104 | 44 | buttons and notices |
| `contrail-wide.ttf` | Contrail Wide | 640 | 112 | 60 | the name of a device, labels |
| `contrail-code.ttf` | Contrail Code | 640 | 112 | 72 | codes and numbers: capitals, digits, space and hyphen only |
| `letters.txt` | | | | | the code points the three text cuts have. The overlay reads it to know when a name needs a font of the machine |
| `LICENSE-Mona-Sans.txt` | | | | | the SIL Open Font License 1.1 they all come under |

The licence reserves the name "Mona". A cut is a changed copy, so none of these may be called Mona Sans:
each has a name of its own, and keeps the copyright and the licence of its source in its name table
(records 0, 13 and 14). `build.py` refuses to write a file that breaks this.

Nothing here is edited by hand. After a change of the source, of the weights in `design/tokens.json` or
of the type in `ui/lib/shared.css`:

    pip install fonttools brotli
    python3 apps/receiver-linux/assets/fonts/build.py

The same source gives the same files, byte for byte.
