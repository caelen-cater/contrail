// The still skies of the page that sends: the display's own sky at five hours, in two shapes. They are its first picture, and
// all that a computer without a graphics card sees of it. The tool of the home screen takes them:
//
//   node apps/receiver-linux/stills/shoot.mjs site/skies/raw --list site/tools/skies.mjs
//   python3 site/tools/skies.py
//
// Without a graphics card that takes a minute or more for each, so .github/workflows/stills.yml does it too (list: site).
const SHAPES = { wide: [1920, 1080], tall: [780, 1688] }
// `hour` is an hour of the scene's model day, with the sun up from 6.1 to 18.9, and `t` the second that its clouds are held at.
const SKIES = {
  dawn: { wide: 'hour=5.8&weather=few&t=90' },
  day: { wide: 'hour=12.5&weather=clear&t=200' },
  gold: { wide: 'hour=18.2&weather=few&t=90' },
  dusk: { wide: 'hour=19.2&weather=few&t=90' },
  night: { wide: 'hour=21.6&weather=few&t=90' },
}
export const STILLS = Object.entries(SKIES).flatMap(([name, asks]) => Object.entries(SHAPES).map(([shape, size]) => ({ file: `${name}-${shape}.webp`, size, ask: asks[shape] ?? asks.wide })))
