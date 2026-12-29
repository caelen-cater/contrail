// Makes the pictures of the sky that the channel shows. They are the finished pictures that the receiver for Linux has
// for computers without a graphics card (apps/receiver-linux/ui/screens/sky/stills): a Roku cannot draw that sky either.
// They have old trails in them and no aircraft, because the channel moves its own. Run it when they have changed, look at
// every picture, run pictures.mjs, which measures the ink for each, and commit them:
//
//   node tools/sky.mjs
//
// It needs Pillow, for the JPEG files.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import skies from './skies.json' with { type: 'json' }

const stills = fileURLToPath(new URL('../../receiver-linux/ui/screens/sky/stills/', import.meta.url))
const out = fileURLToPath(new URL('../channel/images/sky/', import.meta.url))
mkdirSync(out, { recursive: true })
for (const file of readdirSync(out)) if (!skies.some(({ name }) => file === `${name}.jpg`)) rmSync(join(out, file))
for (const { name, from, shade = 0 } of skies) {
  const made = spawnSync('python3', ['-c', `
import sys
from PIL import Image
picture = Image.open(sys.argv[1]).convert('RGB').resize((1920, 1080), Image.LANCZOS)
if float(sys.argv[3]):
    # The time stands here, and light words need a deeper sky than this one
    shade = Image.radial_gradient('L').resize((900, 440)).point(lambda v: round(255 * float(sys.argv[3]) * min(1, max(0, 1.3 * (1 - v / 180)))))
    deep = Image.new('L', picture.size)
    deep.paste(shade, (240 - 450, 965 - 220))
    picture = Image.composite(Image.new('RGB', picture.size, '#1c1c38'), picture, deep)
picture.save(sys.argv[2], quality=82, optimize=True, progressive=False, subsampling=2)
`, join(stills, `${from}.webp`), join(out, `${name}.jpg`), String(shade)], { stdio: 'inherit' })
  if (made.status !== 0) process.exit(1)
  console.log(name)
}
