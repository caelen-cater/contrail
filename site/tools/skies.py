#!/usr/bin/env python3
"""Makes the pictures the page loads from the skies that skies.mjs took: WebP, small enough for a phone on a slow line.

    pip install pillow
    python3 site/tools/skies.py

It also prints the colours of each sky from the top down, for the gradients in src/site.css that stand in
for a picture until it has loaded.
"""

from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
RAW = HERE.parent / "skies" / "raw"
OUT = HERE.parent / "assets"
SIZES = {"wide": (1920, 1080), "tall": (780, 1688)}
QUALITY = 84
# Turned left to right, so that the sun or an aircraft is not where the words of that plate stand.
MIRRORED = {"fog-wide"}
# Kept both ways: as it is behind the code, where the live sky takes over from it, and turned for the plate whose words stand low on the left.
TURNED_TOO = {"gold-wide"}

for source in sorted(RAW.glob("*.png")):
    name, shape = source.stem.rsplit("-", 1)
    picture = Image.open(source).convert("RGB").resize(SIZES[shape], Image.LANCZOS)
    if source.stem in MIRRORED:
        picture = picture.transpose(Image.FLIP_LEFT_RIGHT)
    target = OUT / f"sky-{name}-{shape}.webp"
    picture.save(target, "WEBP", quality=QUALITY, method=6)
    if source.stem in TURNED_TOO:
        picture.transpose(Image.FLIP_LEFT_RIGHT).save(OUT / f"sky-{name}-turned-{shape}.webp", "WEBP", quality=QUALITY, method=6)
    if shape == "wide":
        strip = picture.resize((1, 6), Image.BOX)
        stops = ", ".join("#%02x%02x%02x" % strip.getpixel((0, row)) for row in range(6))
        print(f"{name}: {stops}")
    print(f"  {target.name}: {target.stat().st_size} bytes")
