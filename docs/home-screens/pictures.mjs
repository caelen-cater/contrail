// The pictures of the sky in this folder: the home screen as a display with a graphics card has it. Taken by the tool that
// makes the finished pictures of weak computers, here or on hosted machines (stills.yml, -f list=docs):
//
//   node apps/receiver-linux/stills/shoot.mjs <folder> --list docs/home-screens/pictures.mjs
//   python3 apps/receiver-linux/stills/finish.py <folder> docs/home-screens --plain
const CLOCK = 'clock=24'
export const STILLS = Object.entries({
  sky: `hour=18.5&weather=partly&cloud=40&t=6500&${CLOCK}`,
  'sky-day': `hour=14.2&weather=partly&cloud=40&t=6500&${CLOCK}`,
  'sky-night': `hour=21.4&weather=partly&cloud=40&t=6500&temp=11&${CLOCK}`,
  'sky-above': `view=above&hour=15.4&weather=partly&t=1440&${CLOCK}`,
  'sky-above-evening': `view=above&hour=18.55&weather=partly&t=4100&${CLOCK}`,
  'sky-above-night': `view=above&hour=21.6&weather=partly&t=7380&temp=11&${CLOCK}`,
  'sky-rain': `hour=15.1&weather=rain&temp=9&t=40&card=wide&show_date=1&show_weather=detailed&place=52.37,4.9&placename=Amsterdam&${CLOCK}`,
  'sky-snow': `hour=10.4&weather=snow&temp=-2&t=40&card=wide&show_date=1&show_weather=detailed&place=59.91,10.75&placename=Oslo&${CLOCK}`,
  'sky-storm': `hour=17.2&weather=storm&temp=24&t=40&card=wide&show_date=1&show_weather=detailed&place=41.88,-87.63&placename=Chicago&${CLOCK}`,
  approval: `state=approval&hour=18.5&weather=partly&cloud=40&t=6500&${CLOCK}`,
  'sky-upright': `hour=17.6&weather=partly&cloud=40&t=6500&show_date=1&${CLOCK}`,
}).map(([name, ask]) => ({ file: `${name}.webp`, ask, face: true, ...(name === 'sky-upright' && { size: [1080, 1920] }) }))
