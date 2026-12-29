// Which finished pictures the home screen has for a computer that cannot draw the living sky. Each row is one weather seen
// from one place, and shows the same clouds at all its hours, because the display lays two of a row over each other as the
// sun moves on. `t` is the second at which clouds and trails are held, chosen by looking.
const SUN = {
  // name: [how high the sun stands in degrees, and whether it rises or sets]
  night: [-30], 'first-light': [-9, 'rising'], dawn: [-4, 'rising'], sunrise: [1.5, 'rising'], morning: [9, 'rising'], forenoon: [26, 'rising'],
  noon: [58], afternoon: [26, 'setting'], evening: [9, 'setting'], sunset: [1.5, 'setting'], dusk: [-4, 'setting'], nightfall: [-9, 'setting'],
  // under a closed sky nobody can tell a morning from an evening
  day: [40], low: [8], twilight: [-4],
}
const ROWS = [
  { view: 'ground', weather: 'fair', ask: 'weather=2&cloud=40', t: 6500, at: 'night first-light dawn sunrise morning forenoon noon afternoon evening sunset dusk nightfall' },
  { view: 'ground', weather: 'clear', ask: 'weather=0&cloud=4', t: 5965, at: 'night dawn sunrise morning day evening sunset dusk' },
  { view: 'ground', weather: 'overcast', ask: 'weather=3&cloud=100', t: 40, at: 'night twilight low day' },
  { view: 'ground', weather: 'rain', ask: 'weather=63&cloud=100', t: 40, at: 'night twilight low day' },
  { view: 'ground', weather: 'thunder', ask: 'weather=95&cloud=100', t: 40, at: 'night twilight low day' },
  { view: 'ground', weather: 'snow', ask: 'weather=73&cloud=100&temp=-2', t: 40, at: 'night twilight low day' },
  { view: 'ground', weather: 'fog', ask: 'weather=45&cloud=100', t: 3400, at: 'night twilight low day' },
  { view: 'above', weather: 'fair', ask: 'weather=2&cloud=42', t: 1700, at: 'night dawn sunrise morning day evening sunset dusk' },
  { view: 'above', weather: 'overcast', ask: 'weather=3&cloud=100', t: 2100, at: 'night twilight low day' },
]

const { modelMoment, sunAt } = await import(new URL('../ui/screens/sky/scene/bearing.js', import.meta.url))

/** The hour of the model day at which the sun stands so high. */
function hourFor(height, rising) {
  let [low, high] = rising ? [0.5, 12.5] : [12.5, 24.5]
  for (let i = 0; i < 40; i++) {
    const middle = (low + high) / 2, { at, place } = modelMoment(middle)
    if (sunAt(at, place).height > height === rising) high = middle
    else low = middle
  }
  return Math.round(low % 24 * 1000) / 1000
}

// Every one twice: for displays that lie, and for those that stand upright, which would enlarge a third of the other to their height.
const SHAPES = [{ end: '' }, { end: '-tall', shape: 'tall', size: [1080, 1920] }]

export const STILLS = SHAPES.flatMap(({ end, ...shape }) => ROWS.flatMap(({ view, weather, ask, t, at }) => at.split(' ').map(name => {
  const [height, side] = SUN[name], hour = name === 'night' ? 21.6 : hourFor(height, side === 'rising')      // the night has the moon up
  return { file: `${view}-${weather}-${name}${end}.webp`, ...shape, view, weather, height, ...(side && { side }), ask: `${ask}&view=${view}&hour=${hour}&t=${t}` }
})))
