# The second half of tools/contrast.mjs: the weakest contrast of every piece of text, against the brightest tenth of what is behind it.
import json, sys
from PIL import Image
d = json.load(open(sys.argv[1]+'/items.json'))
def lum(c):
    f = lambda v: (v/255)/12.92 if v/255 <= 0.03928 else ((v/255+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
worst = {}
for shot in d['all']:
    im = Image.open(sys.argv[1]+f"/bg-{shot['i']}.png").convert('RGB')
    sx = im.width / d['w']
    px = im.load()
    for it in shot['items']:
        ls = []
        for yy in range(max(0, int(it['y'])), min(d['h'], int(it['y']+it['h'])), 2):
            for xx in range(max(0, int(it['x'])), min(d['w'], int(it['x']+it['w'])), 3):
                ls.append(px[int(xx*sx), int(yy*sx)])
        if not ls: continue
        ls.sort(key=lum, reverse=True)
        bg = ls[len(ls)//10]
        a = it['c'][3] if len(it['c']) > 3 else 1
        fg = [it['c'][j]*a + bg[j]*(1-a) for j in range(3)]
        l1, l2 = lum(fg), lum(bg)
        ratio = (max(l1, l2)+0.05)/(min(l1, l2)+0.05)
        need = 3 if it['size'] >= 24 or (it['size'] >= 18.66 and it['weight'] >= 700) else 4.5
        k = it['what']
        if k not in worst or ratio/need < worst[k][0]/worst[k][1]: worst[k] = (ratio, need, shot['y'], bg, it['size'])
bad = 0
for k, v in sorted(worst.items(), key=lambda kv: kv[1][0]/kv[1][1]):
    if v[0] < v[1]: bad += 1
    if v[0] < v[1]*1.12: print(('FAIL' if v[0] < v[1] else 'near'), round(v[0], 2), 'needs', v[1], 'y', v[2], 'on', v[3], v[4], 'px', k)
print(len(worst), 'pieces of text,', bad, 'under their contrast')
