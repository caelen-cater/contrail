#!/usr/bin/env python3
"""Makes the first skies of the page from the pictures that the tool of the home screen has taken (skies.mjs): WebP,
small enough for a phone on a slow line. It prints the colours of each from the top down, for the gradients in
src/styles/sky.css that stand in for a picture until it has loaded.

    pip install pillow
    python3 apps/web/tools/skies.py <folder with dawn-wide.png and so on>
"""

import sys
from pathlib import Path

from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "skies"
OUT.mkdir(exist_ok=True)
for source in sorted(Path(sys.argv[1]).glob("*-*.png")):
    picture = Image.open(source).convert("RGB")
    target = OUT / f"sky-{source.stem}.webp"
    picture.save(target, "WEBP", quality=82, method=6)
    strip = picture.resize((1, 6), Image.BOX)
    print(f"{source.stem}: {', '.join('#%02x%02x%02x' % strip.getpixel((0, row)) for row in range(6))}  {target.stat().st_size} bytes")
