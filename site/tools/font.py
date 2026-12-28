#!/usr/bin/env python3
"""Makes the site's type from the web font in design/fonts.

The landing page has to be readable within a second on a slow phone, and the whole
of Mona Sans weighs 308 KB. This keeps the letters the site writes and the part of
each axis it uses. It is a changed copy, and the licence reserves the name "Mona",
so it carries a name of its own, with the copyright and the licence left in it.

Run it after a change of design/fonts or of the axes the stylesheet asks for:

    pip install fonttools brotli
    python3 site/tools/font.py
"""

from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[1] / "design" / "fonts" / "mona-sans.woff2"
OUT = HERE.parent / "assets" / "contrail-sans.woff2"

FAMILY = "Contrail Sans"
KEPT = (0, 13, 14)
RESERVED = "mona"

# What the stylesheet uses: light figures to wide semibold capitals, the text cut and the display cut.
AXES = {"wght": (300, 680), "wdth": (100, 112), "opsz": (16, 72)}
LETTERS = "".join(chr(point) for point in range(0x20, 0x7F)) + "\u00a0\u00a9\u00b0\u00b7\u2018\u2019\u201c\u201d\u2026\u2192\u2197\u2212"
AXIS_NAMES = {"wght": "Weight", "wdth": "Width", "opsz": "Optical Size"}
FEATURES = ["kern", "mark", "ccmp", "liga", "locl", "case", "tnum"]


def main() -> None:
    font = TTFont(SOURCE, recalcTimestamp=False)
    version = font["name"].getDebugName(5).split(";")[0]
    font = instancer.instantiateVariableFont(font, AXES)
    options = subset.Options(layout_features=FEATURES, hinting=False, notdef_outline=True, name_IDs=["*"], flavor="woff2")
    subsetter = subset.Subsetter(options)
    subsetter.populate(text=LETTERS)
    subsetter.subset(font)

    names = font["name"]
    names.names = [record for record in names.names if record.nameID in KEPT]
    postscript = FAMILY.replace(" ", "")
    note = f"{version}; cut for the Contrail site, " + ", ".join(f"{axis} {low} to {high}" for axis, (low, high) in AXES.items())
    for identifier, text in ((1, FAMILY), (2, "Regular"), (3, f"{version};{postscript}"), (4, FAMILY), (5, note), (6, postscript)):
        names.setName(text, identifier, 3, 1, 0x409)
    for record in names.names:
        if record.nameID not in KEPT:
            assert RESERVED not in record.toUnicode().lower(), record.toUnicode()
    assert set(KEPT) <= {record.nameID for record in names.names}, "lost its copyright or its licence"

    # The axes are named by records that went with the old names. Firefox throws away a table that points at a
    # name which is not there, and says so in the console of every page. So the axes get their names back, and
    # the named instances and the table of styles, which only a font menu reads, are left out.
    for axis in font["fvar"].axes:
        names.setName(AXIS_NAMES[axis.axisTag], axis.axisNameID, 3, 1, 0x409)
    font["fvar"].instances = []
    del font["STAT"]
    used = {record.nameID for record in names.names}
    assert all(axis.axisNameID in used for axis in font["fvar"].axes)

    font.flavor = "woff2"
    font.save(OUT)
    print(f"{OUT.name}: {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()
