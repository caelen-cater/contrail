"""Makes WebP files of the pictures that shoot.mjs has taken, and the list that the home screen reads.

    python3 finish.py <folder with png and json> [<out>]      out: ../ui/screens/sky/stills

Together they may take as much room in the program as LIMIT says. A smooth sky at night is where a small file shows first,
as bands, so dark pictures are kept finer than bright ones."""
import json
import os
import sys

from PIL import Image

LIMIT = 12_000_000
here = os.path.dirname(os.path.abspath(__file__))
source, out = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.path.join(here, '../ui/screens/sky/stills')
os.makedirs(out, exist_ok=True)
stills = [json.load(open(os.path.join(source, name))) for name in sorted(os.listdir(source)) if name.endswith('.json')]
if not stills:
    sys.exit('no pictures')


def write(finer):
    total = 0
    for still in stills:
        picture = Image.open(os.path.join(source, still['file'].replace('.webp', '.png'))).convert('RGB')
        quality = min(97, (95 if still["look"]["light"] < 0.25 else 90) + finer)
        path = os.path.join(out, still['file'])
        picture.save(path, quality=quality, method=6)
        total += os.path.getsize(path)
    return total


for finer in range(0, -30, -4):
    total = write(finer)
    if total < LIMIT * 0.98:
        break
kept = {still['file'] for still in stills}
listed = os.path.join(out, 'list.js')
# A few pictures that were made again take the place of the old ones, and the others stay.
if os.path.exists(listed):
    text = open(listed, encoding='utf-8').read()
    stills += [old for old in json.loads(text[text.index('['):]) if old['file'] not in kept and os.path.exists(os.path.join(out, old['file']))]
stills.sort(key=lambda still: still['file'])
with open(listed, 'w', encoding='utf-8') as file:
    rows = ',\n'.join('  ' + json.dumps(still, separators=(', ', ': ')) for still in stills)
    file.write(f'// Written by apps/receiver-linux/stills/finish.py: the finished pictures, and what the face has to know of each.\nexport default [\n{rows}\n]\n')
print(f'{len(kept)} pictures, {total / 1e6:.1f} MB')
