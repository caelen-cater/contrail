"""Packs the Yale Bright Star Catalogue into src/weather/bright.js.

    curl -O http://tdc-www.harvard.edu/catalogs/bsc5.dat.gz && python3 stars.py bsc5.dat.gz bright.js

The catalogue: Hoffleit and Warren, The Bright Star Catalogue, 5th revised edition (preliminary), Yale University
Observatory 1991; free of rights, distributed by the Astronomical Data Center of NASA. For every star down to magnitude
5.8, the brightest first: right ascension and declination for the year 2000 (two bytes each), the magnitude in steps of
0.04 from -1.6 and the colour B-V in steps of 0.01 from -0.4 (one byte each)."""
import base64, gzip, struct, sys
stars = []
for line in gzip.open(sys.argv[1]).read().decode('latin1').split('\n'):
    if len(line) < 107 or not line[75:77].strip(): continue
    bright = float(line[102:107])
    if bright > 5.8: continue
    around = (int(line[75:77]) + int(line[77:79]) / 60 + float(line[79:83]) / 3600) / 24
    high = (1 if line[83] == '+' else -1) * (int(line[84:86]) + int(line[86:88]) / 60 + int(line[88:90]) / 3600)
    colour = float(line[109:114]) if line[109:114].strip() else 0.4
    stars.append((bright, around, high, colour))
stars.sort()
data = b''.join(struct.pack('<HHBB', round(a * 65536) % 65536, round((h + 90) / 180 * 65535), round((b + 1.6) / 0.04), min(255, max(0, round((c + 0.4) / 0.01)))) for b, a, h, c in stars)
open(sys.argv[2], 'w').write(f'''// The {len(stars)} stars that are brighter than magnitude 5.8, from the Yale Bright Star Catalogue (5th edition, Hoffleit and Warren
// 1991, free of rights), packed by tools/stars.py: right ascension, declination (2 bytes each, for the year 2000), magnitude, colour.
export const BRIGHT = '{base64.b64encode(data).decode()}'
''')
print(len(stars), len(data))
