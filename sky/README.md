# The sky

One living picture for the landing page, the display that waits and, later, the television apps: the air from the ground to
the edge of space, clouds that one can fly through, aircraft and the trails they leave, a coast with a harbour town and one
house in it, sun, moon and stars, rain and snow. Plain WebGL 2 in ES modules, no build step, no dependency, nothing is
fetched while it runs: everything grows out of a seed at the start.

```
index.html?shot=beside        plays a view (shots.js has them all), &quality=best|good|low|least
index.html?shot=free&at=-420,70,160&look=60,-14&sun=265,9&fov=50&weather=fair&exposure=1.4      look around: metres from the town, bearing and height
```

## The contract

```js
import { makeSky, towards } from '…/sky/src/index.js'

const sky = await makeSky(canvas, { quality: 'auto', seed: 7, parts: { world: true, flights: true, weather: true } })
                          // 'auto' | 'best' | 'good' | 'low' | 'least'. Rejects where a browser cannot draw it: show a still then.
sky.size(width, height)   // in pixels of the canvas (it sets canvas.width and height)
sky.draw(moment)          // one frame, for any moment in any order: forwards, backwards, standing still, after a jump
await sky.still(moment, { passes, budget, signal })   // the same picture finished with many passes, in slices of `budget` ms
await sky.whole           // fulfilled when the world below is there too; until then there is open sea, then it fades in
sky.where(point)          // { x, y (shares of the picture, from the top left), ahead, far (metres) } in the last frame
sky.places                // known from the start for seed 7, for others null until the world is there: hill and above (the display's two views), home, town, bay, each { at: [x, y, z], bearing?, look? }
sky.screen(source)        // what the display in the house shows: a canvas, a video, an image
sky.quality, sky.cost     // the step it runs at, and what a frame costs in ms, as measured
sky.stop()                // gives everything back
```

A moment is a plain object. Everything in the picture follows from it, so the same moment gives the same picture.

```js
{
  time: 0,                                     // seconds: moves wind, water, traffic, lights, rain
  camera: {
    position: [0, 10600, 0],                   // metres, y up at the origin; the earth is round (see below)
    forward: [0, -0.2, -1], up: [0, 1, 0],     // north is -z, east is +x; `towards(bearing, height)` makes a direction
    fov: 50,                                   // degrees from the top to the bottom of the picture
    moves: [0, 0, 0],                          // metres a second, for what rushes past the lens
  },
  sun: { towards: [x, y, z] },                 // also below the horizon
  moon: { towards: [x, y, z], lit: 0.9 },      // lit: 0 new to 1 full; its horns follow from the sun; may be left out
  stars, planets,                              // from `almanac(date, latitude, longitude)`, which gives sun and moon as well; may be left out
  weather: { scene: 'fair', seed: 28, wind: [8, 1.5], ice: 0.35, haze: 1, living: false, falls: [], stars: 0 },
  flights: [{ position, forward, speed: 236, seed: 3, from: 0, until: 900, life: 1500, turning: 0, unseen: false }],
  exposure: 0.3,                               // left out, the camera finds its own
}
```

- **weather**: `scene` is a name in `src/weather/weather.js` (`fair`, `scraps`, `heaped`, `rolls`, `grey`, `broken`, `overcast`, `rain`, `mackerel`, `storm`, `deck`, `large`), `wind`
  metres a second to the east and to the south, `ice` 0 to 1 for the thin clouds high up, `haze` 1 for clean air and 3 for a
  dull day, `living` clouds that come and go, `falls` a list of `{ kind: 'rain' | 'snow' | 'drizzle' | 'crystals' | 'mist', amount, wind }`.
- **flights**: an aircraft now, and the trail that it has left. `from` and `until`: how many seconds behind it the trail begins and
  ends; `life`: after how many it is gone; `unseen`: the aircraft itself is long past; `bold`: a wider trail for a view from the ground.
- **journey(u, sky.places)** gives camera, sun, moon and time for the landing page's flight, u from 0 (the edge of space, before sunrise) to 1
  (the window of the house, at dusk). It is a function of u alone: it hangs on a scroll bar, stands still anywhere, goes backwards. `STATIONS`
  says where on the way what is. Weather and flights are the page's own.
- **makeSky rejects** with `error.why`: 'webgl', 'halffloat', 'small', and for quality 'auto' also 'software' (no graphics card). Show a still then.
- **The earth is round.** The origin lies on the sea's level; the town is 26 km away and 54 m lower. `sky.places` and
  `sky.world.stand(x, z, above)` give places in metres of the picture; `fallAt(x, z)` in `src/math.js` how far the sea has fallen away.
- A page that hides the canvas simply does not call `draw`. After more than half a second, or a far jump, a picture is built
  anew within the call, which takes as long as several frames.

## Who works where

`src/sky.js` puts it together. `src/air.js` (the one air), `src/light.js` (sun, moon, exposure), `src/clouds/` (volumes, rays, gathering),
`src/picture.js` (what is behind, glare, film), `src/gl.js` and `src/math.js` (the one helper of each kind) belong to the join;
`src/weather/` (kinds of cloud, ice, heaven, what falls) to the weather; `src/world/` is the land, `src/flights/` the aircraft and their trails.

## How it is one picture

- **One light.** Every shader begins with the same text (`air.source`, `CLOUDS`) and is given the same values: `sunAt`, `moonAt`,
  `skyAt(place, normal)`, `skyIn(direction)`, `shadeAt`, `airTo`, and `seen(light, place)`, which lays air and clouds before
  something. All light is written times `exposure`.
- **One horizon.** The tables of the air lie round the true horizon of the camera, and nothing mixes across it.
- **Clouds first.** Clouds are drawn as if nothing else existed. Whatever is solid asks `cloudsTo(place)` how much of them lies
  before it, for each of its samples. So nothing in front of a cloud has a halo.

## Licences

Written for Contrail, Apache-2.0. The methods come from papers and talks: Hillaire 2020 (air), Schneider 2015 to 2023 and Wrenninge
2013 (clouds and light that is scattered often), Karis 2014 and Salvi 2016 (a picture from many frames), Jimenez 2014 (glare), Braun
and Willett 2013 (rivers that cut a land), Bruneton 2010 (the sea far away), Crow 1970 and Unterstrasser 2014 (the life of a trail).
