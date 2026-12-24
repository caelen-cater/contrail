#!/usr/bin/env python3
"""Makes the static fonts of the kiosk overlay from the web fonts in design/fonts.

The overlay draws its own text and cannot read woff2 or variable fonts. Each
file is one weight, with only what the overlay writes. Run it after a change of
design/fonts or of the weights in design/tokens.json:

    pip install fonttools brotli
    python3 apps/receiver-linux/assets/fonts/build.py
"""

import shutil
import tempfile
from pathlib import Path

from fontTools import merge, subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[3] / "design" / "fonts"

# File and family name, weight, width. The widths are those of ui/lib/shared.css.
TEXT = [("contrail-regular", "Contrail Regular", 430, 100), ("contrail-medium", "Contrail Medium", 560, 100), ("contrail-bold", "Contrail Bold", 720, 108)]
CODE_CHARACTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ "


def rename(font: TTFont, family: str) -> None:
    """A name of its own, so that an Archivo installed on the machine is never picked instead."""
    names = font["name"]
    names.names = [record for record in names.names if record.nameID in (0, 13, 14)]
    for identifier, text in ((1, family), (2, "Regular"), (4, family), (6, family.replace(" ", ""))):
        names.setName(text, identifier, 3, 1, 0x409)


def keep(font: TTFont, unicodes: list[int], features: list[str]) -> None:
    options = subset.Options(layout_features=features, hinting=False, notdef_outline=True, name_IDs=["*"], drop_tables=["VDMX", "hdmx", "gasp", "prep", "STAT"])
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)


def text_font(target: Path, family: str, weight: int, width: int) -> None:
    with tempfile.TemporaryDirectory() as folder:
        parts = []
        for name in ("archivo-latin.woff2", "archivo-latin-ext.woff2"):
            font = instancer.instantiateVariableFont(TTFont(SOURCE / name), {"wght": weight, "wdth": width})
            font.flavor = None
            # The two halves share a few accents. The second copy would confuse the merger.
            unicodes = set(font.getBestCmap()) - (set(TTFont(parts[0]).getBestCmap()) if parts else set())
            keep(font, sorted(unicodes), ["kern", "mark", "ccmp"])
            path = Path(folder) / name.replace(".woff2", ".ttf")
            font.save(path)
            parts.append(str(path))
        font = merge.Merger().merge(parts)
    rename(font, family)
    font.save(target)


def code_font(target: Path) -> None:
    font = TTFont(SOURCE / "b612-mono-700.woff2")
    font.flavor = None
    keep(font, [ord(character) for character in CODE_CHARACTERS], [])
    rename(font, "Contrail Code")
    font.save(target)


for file, family, weight, width in TEXT:
    text_font(HERE / f"{file}.ttf", family, weight, width)
code_font(HERE / "contrail-code.ttf")
for licence in ("LICENSE-Archivo.txt", "LICENSE-B612-Mono.txt"):
    shutil.copyfile(SOURCE / licence, HERE / licence)
