#!/usr/bin/env python3
"""Cuts the channel's fonts out of the variable fonts in design/fonts, which a Roku cannot read.

Each cut has the weight, width, optical size and letter spacing that the receiver for Linux gives the same
words (apps/receiver-linux/ui/screens/sky/face/face.css and ui/lib/shared.css). The spacing is in the letters
themselves, because a Label has no field for it.

The licence of the source reserves the name "Mona". A cut is a changed copy, so it has a name of its own and
keeps the copyright and the licence.

    pip install fonttools brotli
    python3 tools/fonts.py
"""

import shutil
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[2] / "design" / "fonts"
OUT = HERE.parent / "channel" / "fonts"

DIGITS = "0123456789"
CAPITALS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
PLAIN = "".join(map(chr, range(32, 127))) + "’…·→"
# Copyright, licence and where the licence is: what a changed copy has to keep.
KEPT = (0, 13, 14)

# File, weight, width, optical size, spacing in em, letters (None: all that people write names with).
CUTS = [
    ("label", 560, 106, 28, 0.012, None),
    ("words", 460, 102, 28, 0.008, PLAIN),
    ("strong", 640, 106, 28, 0.008, PLAIN),
    ("clock", 320, 100, 100, 0, DIGITS + ":"),
    ("clock-light", 300, 100, 100, 0, DIGITS + ":"),
    ("figure", 430, 100, 44, -0.005, DIGITS + "-−°"),
    ("name", 640, 112, 72, 0, None),
    ("kicker", 640, 112, 28, 0.1, PLAIN),
    ("text", 440, 104, 44, 0, PLAIN),
    ("button", 560, 104, 44, 0, PLAIN),
    *[(f"code-{width}", 640, width, 72, 0.03, DIGITS + CAPITALS) for width in range(76, 113, 4)],
]


def capital_forms(font):
    """The figures that are drawn to stand beside capitals become the only ones, as `case` would choose them."""
    forms = {}
    for record in font["GSUB"].table.FeatureList.FeatureRecord:
        if record.FeatureTag == "case":
            for index in record.Feature.LookupListIndex:
                for table in font["GSUB"].table.LookupList.Lookup[index].SubTable:
                    forms.update(getattr(table, "mapping", {}))
    for table in font["cmap"].tables:
        for code, glyph in table.cmap.items():
            table.cmap[code] = forms.get(glyph, glyph)


def cut(source, file, axes, spacing, letters):
    font = instancer.instantiateVariableFont(TTFont(SOURCE / source, recalcTimestamp=False), axes)
    font.flavor = None
    version = font["name"].getDebugName(5).split(";")[0]
    if file.startswith("code"):
        capital_forms(font)
    if letters is None:
        # Latin in all its European and Vietnamese forms, and the signs that go with it.
        unicodes = [c for c in font.getBestCmap() if c < 0x250 or 0x1E00 <= c < 0x1F00 or 0x2010 <= c < 0x2040 or c in (0x20AC, 0x2122)]
    else:
        unicodes = [ord(letter) for letter in letters]
    options = subset.Options(layout_features=["kern", "mark", "mkmk", "ccmp"], hinting=False, notdef_outline=True, name_IDs=["*"], drop_tables=["STAT", "GDEF"] if letters else ["STAT"])
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)

    extra = round(spacing * font["head"].unitsPerEm)
    metrics = font["hmtx"].metrics
    for glyph, (advance, side) in metrics.items():
        if advance:
            metrics[glyph] = (advance + extra, side)

    family = "Contrail " + file.replace("-", " ").title()
    names = font["name"]
    names.names = [record for record in names.names if record.nameID in KEPT]
    details = f"{version}; cut for Contrail on Roku at {', '.join(f'{k} {v}' for k, v in axes.items())}"
    for identifier, text in ((1, family), (2, "Regular"), (3, f"{version};{family.replace(' ', '')}"), (4, family), (5, details), (6, family.replace(" ", ""))):
        names.setName(text, identifier, 3, 1, 0x409)
    for record in names.names:
        assert record.nameID in KEPT or "mona" not in record.toUnicode().lower(), record.toUnicode()
    assert set(KEPT) <= {record.nameID for record in names.names}

    path = OUT / f"{file}.ttf"
    font.save(path)
    hhea = font["hhea"]
    print(f"{path.name}: {font['maxp'].numGlyphs} glyphs, {path.stat().st_size} bytes, ascent {hhea.ascent / font['head'].unitsPerEm:.3f}, descent {hhea.descent / font['head'].unitsPerEm:.3f}")


OUT.mkdir(parents=True, exist_ok=True)
for file, weight, width, optical, spacing, letters in CUTS:
    cut("mona-sans.woff2", file, {"wght": weight, "wdth": width, "opsz": optical}, spacing, letters)
cut("mona-sans-mono.woff2", "address", {"wght": 560}, -0.02, PLAIN)
shutil.copyfile(SOURCE / "LICENSE-Mona-Sans.txt", OUT / "LICENSE-Mona-Sans.txt")
