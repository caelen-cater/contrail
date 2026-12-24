#!/usr/bin/env python3
"""Makes the static fonts of the kiosk overlay from the web font in design/fonts.

The overlay draws its own text and cannot read woff2. Each file is one cut of
design/fonts/mona-sans.woff2: one weight, one width, one optical size, with only
what the overlay writes. A cut weighs a tenth of the whole font unpacked.

The licence of the source reserves the name "Mona". A cut is a changed copy,
so it carries a name of its own, and the copyright and the licence stay in it.

Run it after a change of design/fonts, of the weights in design/tokens.json or
of the type in ui/lib/shared.css:

    pip install fonttools brotli
    python3 apps/receiver-linux/assets/fonts/build.py
"""

import json
import shutil
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

HERE = Path(__file__).resolve().parent
DESIGN = HERE.parents[3] / "design"
SOURCE = DESIGN / "fonts" / "mona-sans.woff2"
LICENCE = "LICENSE-Mona-Sans.txt"
WEIGHT = {name: int(value) for name, value in json.loads((DESIGN / "tokens.json").read_text())["weight"].items()}

# Copyright, licence and where the licence is: the records a changed copy has to keep.
KEPT = (0, 13, 14)
RESERVED = "mona"

# A code is capitals and digits. The hyphen is the one that is drawn for capitals.
CODE_CHARACTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ -"
TEXT_FEATURES = ["kern", "mark", "mkmk", "ccmp", "liga", "locl"]

# The wide style of the product, for the name of a device, for codes and for numbers.
WIDE = (640, 112)

# File, family, weight, width, optical size, characters (all of them when None).
# Weights and widths are those of ui/lib/shared.css: sentences as they come, what
# can be chosen a little wider, names and codes in the wide style. The optical
# size is the one the page asks for (its `--cut-text` and `--cut-display`), or
# lies between those of the sizes a cut is drawn at.
CUTS = [
    ("contrail-regular", "Contrail Regular", WEIGHT["regular"], 100, 44, None),
    ("contrail-medium", "Contrail Medium", WEIGHT["medium"], 104, 44, None),
    ("contrail-wide", "Contrail Wide", *WIDE, 60, None),
    ("contrail-code", "Contrail Code", *WIDE, 72, CODE_CHARACTERS),
]


def cut(family: str, weight: int, width: int, optical: int, characters: str | None) -> TTFont:
    # The date of the source stays, so that the same source gives the same files.
    font = instancer.instantiateVariableFont(TTFont(SOURCE, recalcTimestamp=False), {"wght": weight, "wdth": width, "opsz": optical})
    font.flavor = None
    version = font["name"].getDebugName(5).split(";")[0]
    if characters is None:
        unicodes, features = sorted(font.getBestCmap()), TEXT_FEATURES
    else:
        capital_forms(font)
        unicodes, features = [ord(character) for character in characters], ["kern"]
    options = subset.Options(layout_features=features, hinting=False, notdef_outline=True, name_IDs=["*"], drop_tables=["STAT"])
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)
    rename(font, family, f"{version}; cut for the Contrail overlay at wght {weight}, wdth {width}, opsz {optical}")
    return font


def capital_forms(font: TTFont) -> None:
    """Makes the forms of the `case` feature the only ones, for a cut that never has small letters beside them."""
    forms = {}
    for record in font["GSUB"].table.FeatureList.FeatureRecord:
        if record.FeatureTag == "case":
            for index in record.Feature.LookupListIndex:
                for table in font["GSUB"].table.LookupList.Lookup[index].SubTable:
                    forms.update(getattr(table, "mapping", {}))
    for table in font["cmap"].tables:
        for code, glyph in table.cmap.items():
            table.cmap[code] = forms.get(glyph, glyph)


def rename(font: TTFont, family: str, version: str) -> None:
    """A name of its own, which the licence asks for, and which a copy of the source on the machine never answers to."""
    names = font["name"]
    names.names = [record for record in names.names if record.nameID in KEPT]
    postscript = family.replace(" ", "")
    for identifier, text in ((1, family), (2, "Regular"), (3, f"{version.split(';')[0]};{postscript}"), (4, family), (5, version), (6, postscript)):
        names.setName(text, identifier, 3, 1, 0x409)


def check(font: TTFont, family: str) -> None:
    kept = {record.nameID for record in font["name"].names}
    assert set(KEPT) <= kept, f"{family} lost its copyright or its licence"
    for record in font["name"].names:
        if record.nameID not in KEPT:
            assert RESERVED not in record.toUnicode().lower(), f"{family} is named after the source: {record.toUnicode()}"
    assert not {"fvar", "gvar", "avar", "STAT"} & set(font.keys()), f"{family} is still a variable font"
    assert "GPOS" in font, f"{family} has no kerning"


def ranges(points: list[int]) -> str:
    """Runs of code points, in hexadecimal: `20-7e a0-ac ...`."""
    runs: list[list[int]] = []
    for point in points:
        if runs and point == runs[-1][1] + 1:
            runs[-1][1] = point
        else:
            runs.append([point, point])
    return " ".join(f"{first:x}-{last:x}" for first, last in runs)


letters = None
for file, family, weight, width, optical, characters in CUTS:
    font = cut(family, weight, width, optical, characters)
    check(font, family)
    target = HERE / f"{file}.ttf"
    font.save(target)
    print(f"{target.name}: {family}, {font['maxp'].numGlyphs} glyphs, {target.stat().st_size} bytes")
    if characters is None:
        has = ranges(sorted(font.getBestCmap()))
        assert letters in (None, has), f"{family} has other letters than the cuts before it"
        letters = has
# The overlay reads this to know when a name needs a font of the machine.
(HERE / "letters.txt").write_text(f"{letters}\n")
shutil.copyfile(DESIGN / "fonts" / LICENCE, HERE / LICENCE)
