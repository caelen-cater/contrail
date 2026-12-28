"""Puts frames of a film beside each other, and enlarged pieces of them, so that motion can be judged in one picture.

    python3 sheet.py <folder of frames> <out.jpg> [--every 6] [--piece x,y,w,h] [--across 4]

A piece is given in shares of the picture (0 to 1). Two more lines are printed: how much neighbouring frames differ, and
how much of that is flicker, which is what goes and comes back within three frames."""
import argparse, glob, os
from PIL import Image, ImageChops, ImageStat

ask = argparse.ArgumentParser()
ask.add_argument('frames'); ask.add_argument('out'); ask.add_argument('--every', type=int, default=6)
ask.add_argument('--piece'); ask.add_argument('--across', type=int, default=4); ask.add_argument('--most', type=int, default=16)
to = ask.parse_args()
files = sorted(glob.glob(os.path.join(to.frames, '*.jpg')))
pictures = [Image.open(f).convert('RGB') for f in files]
if to.piece:
    x, y, w, h = map(float, to.piece.split(','))
    pictures = [p.crop((int(x * p.width), int(y * p.height), int((x + w) * p.width), int((y + h) * p.height))) for p in pictures]
shown = pictures[::to.every][:to.most]
wide = 1920 // to.across
tall = round(wide * shown[0].height / shown[0].width)
rows = -(-len(shown) // to.across)
sheet = Image.new('RGB', (wide * to.across, tall * rows))
for i, p in enumerate(shown):
    sheet.paste(p.resize((wide, tall), Image.LANCZOS), (i % to.across * wide, i // to.across * tall))
sheet.save(to.out, quality=90)
grey = [p.convert('L') for p in pictures]
mean = lambda image: ImageStat.Stat(image).mean[0]
if len(grey) > 2:
    steps = [mean(ImageChops.difference(a, b)) for a, b in zip(grey, grey[1:])]
    half = [ImageChops.add(a, c, 2) for a, c in zip(grey, grey[2:])]
    flicker = [mean(ImageChops.difference(b, h)) for b, h in zip(grey[1:], half)]
    print(f'step between frames {sum(steps) / len(steps):.3f} (most {max(steps):.3f}) of 255')
    print(f'flicker {sum(flicker) / len(flicker):.3f} (most {max(flicker):.3f}) of 255')
