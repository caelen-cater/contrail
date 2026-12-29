// The still skies of the page that sends: the display's own sky at five hours, in two shapes. They are its first picture, and
// all that a computer without a graphics card sees of it. The tool of the home screen takes them:
//
//   node apps/receiver-linux/stills/shoot.mjs <folder> --list apps/web/tools/skies.mjs
//   python3 apps/web/tools/skies.py <folder>
//
// Without a graphics card that takes a minute or more for each, so .github/workflows/stills.yml does it too (-f list=web).
const SHAPES = { wide: [1920, 1080], tall: [1080, 2338] }
// `hour` is an hour of the scene's model day, with the sun up from 6.1 to 18.9, and `t` the second that its clouds are held at.
// The page's own sky is a quiet one (WEATHER in apps/web/src/ui/sky.ts): some small clouds, and next to nothing over them.
const QUIET = '&weather=few&low=16&mid=0&high=5'
const SKIES = {
  dawn: { wide: `hour=5.8&t=5180${QUIET}` },
  day: { wide: `hour=12.5&t=5180${QUIET}` },
  gold: { wide: `hour=18.2&t=5180${QUIET}` },
  dusk: { wide: `hour=19.2&t=5180${QUIET}` },
  night: { wide: `hour=21.6&t=5180${QUIET}` },
}
export const STILLS = Object.entries(SKIES).flatMap(([name, asks]) => Object.entries(SHAPES).map(([shape, size]) => ({ file: `${name}-${shape}.webp`, size, ask: asks[shape] ?? asks.wide })))
