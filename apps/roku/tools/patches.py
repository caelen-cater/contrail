"""Helps pictures.mjs: puts the frame of a nine-patch around the shapes that a Roku stretches, paints the trail,
and measures how bright each sky is behind the words."""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
images = Path(sys.argv[1])

for path, x, *y in json.loads(sys.argv[2]):
    y = y[0] if y else x
    shape = Image.open(path).convert("RGBA")
    w, h = shape.size
    out = Image.new("RGBA", (w + 2, h + 2), (0, 0, 0, 0))
    out.paste(shape, (1, 1))
    # Black on the left and at the top says what may be stretched, and at the right and the foot where a text goes.
    for i in range(x, w - x):
        out.putpixel((1 + i, 0), (0, 0, 0, 255))
        out.putpixel((1 + i, h + 1), (0, 0, 0, 255))
    for i in range(y, h - y):
        out.putpixel((0, 1 + i), (0, 0, 0, 255))
        out.putpixel((w + 1, 1 + i), (0, 0, 0, 255))
    out.save(path, optimize=True)

# The trail, 1600 dots long and 28 high, the aircraft at its right end. Every column is what is left of two jets
# after a time that grows to the left.
rng = np.random.default_rng(7)
LONG, HIGH = 1600, 28
age = np.linspace(1, 0, LONG)


def drift(cells, size):
    """Smooth noise from -1 to 1 along the trail."""
    points = rng.uniform(-1, 1, cells + 3)
    at = np.linspace(0, cells, size)
    i = at.astype(int)
    f = at - i
    f = f * f * (3 - 2 * f)
    return points[i] * (1 - f) + points[i + 1] * f


gap = 3.2 * np.clip(1 - age / 0.16, 0, 1)
width = 1.0 + 5.2 * age**0.8 * (1 + 0.22 * drift(46, LONG) * np.clip(age * 3, 0, 1))
middle = HIGH / 2 + 2.2 * age * drift(9, LONG) + 0.9 * age * drift(38, LONG)
strength = np.clip((1 - age) / 0.012, 0, 1) * (1 - age) ** 0.55 * (0.96 - 0.42 * age) * (1 + 0.16 * drift(70, LONG) * age)
rows = np.arange(HIGH)[:, None] + 0.5
jets = sum(np.exp(-(((rows - middle + side * gap) / width) ** 2)) for side in (-1, 1)) / (1 + np.clip(1 - gap / 1.6, 0, 1))
alpha = np.clip(jets * strength, 0, 1)
trail = np.full((HIGH, LONG, 4), 255, dtype=np.uint8)
trail[..., 3] = np.round(alpha * 255)
Image.fromarray(trail).save(images / "trail.png", optimize=True)

# Which ink the words at the foot need, from where the sky screen looks for the time: dark on a bright sky, and
# light from dusk on, as the receiver for Linux has it.
inks = {}
for path in sorted((images / "sky").glob("*.jpg")):
    sky = np.asarray(Image.open(path).convert("RGB"), dtype=float) / 255
    luma = sky @ [0.2126, 0.7152, 0.0722]
    h, w = luma.shape
    foot = luma[int(0.77 * h) : int(0.95 * h), : int(0.36 * w)].mean()
    inks[path.stem] = {"dark": bool(foot > 0.62), "brightness": round(float(foot), 2)}
(HERE / "inks.json").write_text(json.dumps(inks, indent=2) + "\n")
