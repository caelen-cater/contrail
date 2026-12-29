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
                          // `budget: 22` for 'auto' on a page with 30 pictures a second (11 ms a frame otherwise), `stays: true` where the camera never moves; `fade: 0` for parts that are there at once;
                          // `first: moment`: that picture is made during the start, in slices, and stands on the canvas when makeSky is done; `signal`: an AbortSignal that ends a start
sky.size(width, height)   // in pixels of the canvas (it sets canvas.width and height)
sky.draw(moment)          // one frame, for any moment in any order: forwards, backwards, standing still, after a jump
await sky.still(moment, { passes, budget, signal })   // the same picture finished with many passes, in slices of `budget` ms
sky.onagain(listener)     // told when all was made again after the browser took the card away; the last moment has been drawn then
sky.onlost(listener)      // told when the card is taken away: with true while it may come back, with false when it will not. Then show something else, and stop()
await sky.whole           // fulfilled when all is there: with `first`, aircraft and their trails, rain, fog and storms, and the world below come after the first picture, each fades in (until then open sea)
sky.where(point)          // { x, y (shares of the picture, from the top left), ahead, far (metres) } in the last frame
                          // The point is where a thing is drawn, and what stands on the land is drawn round the earth: 11 cm beside its place on the map at the house (`inHouse` in site/src/way.js)
sky.places                // known from the start for seed 7, for others null until the world is there: hill and above (the display's two views), home, town, bay, each { at: [x, y, z], bearing?, look? }
sky.screen(source)        // what the display in the house shows: a canvas, a video, an image. It may be given at any time, and is kept until the house is there
sky.quality, sky.cost     // the step it runs at, and what a frame costs the card in ms, as measured (0 while nothing is known)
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

- **weather** is what `weather('mackerel')`, `weather({ code: 61, cloud: 100, wind, temp, … })` (the numbers of a weather service) or
  `change(from, to, share)` give, or a short form of it: `scene` is a name (`WEATHERS`: clear, scraps, fair, heaped, broken, rolls, overcast, mackerel, hooks, threads,
  halo, glass, mist, fog, drizzle, rain, downpour, showers, snow, flurries, storm, deck), `wind` metres a second to the east and to the south, `ice` 0 to 1 for the
  thin clouds high up, `haze` 1 for clean air and 3 for a dull day, `living` clouds that come and go, `falls` a list of `{ kind: 'rain' | 'snow' | 'drizzle' |
  'crystals' | 'mist', amount, wind }`. `src/weather/README.md` says what else there is and how it is drawn.
- **flights**: an aircraft now, and the trail that it has left. `from` and `until`: how many seconds behind it the trail begins and
  ends; `life`: after how many it is gone; `unseen`: the aircraft itself is long past; `bold`: a wider trail for a view from the ground.
- **journey(u, sky.places)** gives camera, sun, moon and time for the landing page's flight, u from 0 (the edge of space, before sunrise) to 1
  (the window of the house, at dusk). It is a function of u alone: it hangs on a scroll bar, stands still anywhere, goes backwards. `STATIONS`
  says where on the way what is. Weather and flights are the page's own; the shot `journey` takes a deck of cloud that opens over the coast,
  `change(weather('deck'), weather('fair'), (u - 0.5) / 0.1)`, so that the evening sun reaches town and fields.
- **makeSky rejects** with `error.why`: 'webgl', 'halffloat', 'small', for quality 'auto' also 'software' (no graphics card), 'lost' (the browser took the card away and did not give it back) and 'stopped' (by your `signal`). Show a still then.
- **The earth is round.** The origin lies on the sea's level; the town is 26 km away and 54 m lower. `sky.places` and
  `sky.world.stand(x, z, above)` give places in metres of the picture; `fallAt(x, z)` in `src/math.js` how far the sea has fallen away.
- **Give makeSky the `first` moment.** Without it the first `draw` makes the volumes of its clouds in one go, which holds a page up for a second.
- A page that hides the canvas simply does not call `draw`. After more than half a second, or a far jump, a picture is built anew: with 'auto' (or `gently: true`) it begins
  blurred and is sharp ten frames later; otherwise it is whole within the call, which takes as long as a dozen frames.
- **How often to draw**: in every frame while the camera moves; thirty times a second at the most while it rests, half of that when nobody has touched the page for a while.

## How it is one picture

- **One light.** Every shader begins with the same text (`air.source`, `CLOUDS`, `MORE`) and is given the same values: `sunAt`, `moonAt`,
  `skyAt(place, normal)`, `skyIn(direction)`, `shadeAt(place)`, `airTo(place)`, `cloudsTo(place)`. All light is written times `exposure`, because
  a moonlit field is a hundred thousand times darker than a sunlit one.
- **One air** (`air.js`, after Hillaire 2020): what it lets through and what it throws on, for sun and moon at once, from the ground to
  400 km. Its tables are small and are drawn anew whenever haze, sun or height change, so these may change in every frame. They lie round the true horizon of the camera, and
  nothing mixes across it: sky, sea, land and clouds meet in one line at every height.
- **Clouds first** (`clouds/`). They are drawn as if nothing else existed: a ray for every ninth or sixteenth pixel, put into what has
  gathered, there where wind and camera have moved it. Whatever is solid writes down how much of the clouds lies before it, for each of
  its samples, and they are laid over it afterwards. So nothing in front of a cloud has a halo, and a hill can stand in one.
- **Land with few pixels** (`gather.js`). Land and sea are drawn with a third to a half of the pixels, every frame a little beside the last, and
  gathered the same way. What they are made of is looked up as finely as the finished picture shows it (`finer`), not as finely as this one is. Masts, lamps and hedges stand still, and the dearest part has less to do. What covers a third of a pixel (leaves,
  the rim of the maps, the world while it comes in) is drawn in a third of the frames.
- **Trails** are gathered like clouds; far ones, which are threads, get a ray for every pixel. **Aircraft** come last, at full size with four
  samples, and ask what clouds and trails lie before them.
- **The sea** mirrors the sky and the clouds that are there: they are drawn once more, very small, from as far below the water as the
  camera is above it. **Towns** shine at the clouds above them.
- **From far above** (`far.js`) the earth is one picture of 5200 km, drawn at the start: coasts that go on where the maps of the world end, large
  weather, the lights of towns. Clouds beyond 110 to 230 km, and all of them from above 45 to 90 km, are a pattern of it. The same picture
  thins the clouds where the weather is better, so that nobody sees them repeat.
- **The film** (`picture.js`, `light.js`): the camera opens for the height of the sun and a little for what it sees, worked out from this very
  picture, so it never lags; glare; a curve in which bright colours run into each other.
- **Clouds and land take turns** while the camera moves: one of the two is drawn in a frame, the other is moved to where the camera is now, by its
  own distances. When everything rushes by, both are drawn.
- **On a fast way down**, and when a page is scrolled with one turn of the wheel, what was before is of little use: then more rays are sent, and nothing is looked back at. Anything that still takes from the
  last picture then shows the edges of that picture in the new one.
- **What a frame has missed stays**: a hull a kilometre away is lower than a pixel. What has gathered at the same distance is kept, whatever the
  neighbours of this frame say. While the light changes quickly, as at a sunset, every pixel of a cloud learns it at the same time.
- **A camera that stands still** gets a new picture of clouds and land over five or six frames, a part of it in each. Aircraft go on in every
  frame, and between two pictures the wind takes the clouds along.
- **Steps**: `best`, `good`, `low`, `least` (`QUALITY` in `sky.js`). A step says with how many pixels it draws at the most; a window that has no more than that gets a picture of its own size.
- **'auto'** climbs a ladder of nine rungs (`judge.js`): a step, and how large its picture is, which goes first because nobody sees it. Two things speak (`clock.js`). One is the screen: how much
  longer it takes from picture to picture than the turns of the screen between them, so that a page which rests on purpose, a screen with fifty turns a second and a browser that saves its
  battery are not taken for a slow card. As long as the pictures come in time, nothing is given up. The other is the card's own clock, where the browser has one; where it has none, a camera that
  always rests waits for the card now and then. Down at once and as far as it takes; up within seconds, but not again to a rung that was too dear for twenty seconds, and for twice as long after
  each further try. Nothing jumps when it changes, because what has gathered goes on.
- **Close to the ground** (below 170 m) the land gets more pixels with several samples each, and while the camera passes things it is drawn in every frame: the rims of roofs and trees are what one looks at there. From higher up neither is worth its price: both began at 480 m at first, and the bay took 27 ms of the card in `good` instead of 14.
- **A camera that rests** gets a larger picture from its fourth frame on, as large as the card can bear, and loses it with its first step. So a scroll that stops becomes sharp by itself.
- **A trail that fills the picture** gets fewer rays, one for sixteen or twenty-five pixels: it is close by, and its lumps are wide.
- **A lost card** is noticed, and everything is made again, with a step or two less. Not for ever: a card that is taken away three times within ten minutes is left alone.
- **Shaders are asked for in stages** (`gl.js`, `tend`): those of the first picture first, a few at a time, or one after the other where the browser cannot say when one is there. Nobody
  may call `use()` on a program that was just made: that holds the page up until it is there.

## Working on it

`src/sky.js` puts it together. `air.js`, `light.js`, `clouds/`, `gather.js`, `picture.js`, `far.js`, `gl.js` and `math.js` are the join; `weather/` has the kinds of
cloud, ice, mist, what falls, sun, moon and stars; `world/` the land and what stands on it; `flights/` the aircraft, their trails and the traffic. Each of the folders has
a README that says how it works.

- A time that goes to a shader is wrapped first (`LAP` in `math.js`, or an hour): a display counts from the beginning of 2026, and numbers of 32 bits step by two seconds after a year.
- Whatever is worked out from the few rays of a frame has to flow from pixel to pixel (`settle` in `clouds.js`): the nearest or the brightest of nine changes from one square of three to the next, and that is seen as soon as something moves.
- No shader may ask for more than 16 textures: many cards have no more. `gl.js` refuses it everywhere. The ground has 16, so whoever adds
  one to the text that all share has to take one away.
- Windows makes its programs with a compiler that writes every function out wherever it is called. What asks for much stands in one place of a shader's text, inside a loop if need
  be, and a loop with many turns ends at `n + more_` (`OPEN_END` in `air.js`), or it is written out too. `try.mjs` with `do=shaders` says what each program takes.
- A list that is drawn with instances stands behind a value for each corner: that one at place 0, the list after it, and the vertex array is not changed again. What is the same for a whole
  draw is a uniform and not `vertexAttrib4f`. Otherwise Firefox on Windows gave the shader zeros, without a word, and no tree stood there.
- Draw into no more than two half float pictures at once, or ask `together` in `gl.js` how many the card can bear.
- `node e2e/graphics/sky.mjs chromium` draws the main views small, without a graphics card, and compares them with `test/`; `--keep` writes
  those anew. `.github/workflows/sky.yml` does it for every change, in Chromium, WebKit and Firefox.
- `node e2e/graphics/life.mjs chromium 3` lets one live for three days: the card is lost while it begins, there are two of them, the window changes its shape, every weather
  comes and goes, and in the end nothing may be left on the card. The same workflow does it.
- `node e2e/graphics/try.mjs <browser>` opens a page that tries the sky by itself and sends home what it finds: how long a start takes and what held the page up, what a frame and
  what each program of it cost, what stands in every table, pictures. It works in the browsers of Playwright, in Safari, in an iPhone's simulator and an Android emulator, and
  `gh workflow run everywhere.yml -f where=windows,android,mac,phone,linux` runs it on all of them. `e2e/graphics/try/try.js` says what may be asked for.
- `gh workflow run film.yml -f folder=sky -f shots=bay,cost-bay-good -f machine=macos-15` films views and measures them on a real card.
  `cost-*` in `shots.json` are for the numbers, `small-*` for machines without a card. More words for the address are in `page.js`.

## What it costs

Milliseconds of the card for one frame of 1920 by 1080 in Chromium on a hosted Mac (its card is an "Apple Paravirtual device": an M1 behind a virtual machine). Measured by `try.mjs`
in December 2026 as the slope between two and twelve frames in one go, so without the wait; the card's own clock says the same.

| | best | good | low | least |
| --- | --- | --- | --- | --- |
| the bay, moving | 19 | 12 | 6.8 | 3.4 |
| beside an aircraft, above the clouds | 25 | 17 | 8.3 | 4.6 |
| along a trail that fills the picture (before it got fewer rays; since then 24 in `good`, 14 in `low`) | 45 | 31 | 19 | 8.4 |
| the display's hill, standing still | 14.5 | 9.4 | 3.9 | 2.3 |
| rain from the hill | 12 | 7.2 | 3.9 | 2.4 |

Clouds and land were made finer after this table: about a fifth more (two versions side by side on one machine, `good`: the bay 11.0 and then 13.6, beside an aircraft 18.6 and 21.0, the hill
9.5 and 11.1). The last run of all, in three browsers on one machine:

| | Chromium | WebKit | Safari 27 |
| --- | --- | --- | --- |
| the bay, `good` / `least` | 15 / 3.9 | 14 / 4.1 | 14 / 4.9 |
| beside an aircraft | 18 / 4.5 | 19 / 6.4 | 19 / 5.5 |
| the display's hill | 10 / 2.5 | 10 / 2.9 | 11 / 3.0 |

Since then the land is drawn finer close to the ground, and in every frame while the camera passes houses. Six pictures in one go, one sixth of that, all on one machine:

| | before | now, `good` | `low` | `least` |
| --- | --- | --- | --- | --- |
| the bay, moving | 13.7 | 13.8 | 8.9 | 4.8 |
| past the houses to the window | 12.8 | 20.6 | 11.6 | |
| the display's hill | 11.2 | 11.3 | | |

By the houses it is the land in every frame that costs, not its samples: two cost as much as four, and none saves 2 to 3 ms and makes the roofs ragged (`near=0.75,0` in the address of the film
tool's page). The display's home screen in a browser on such a Mac (`home.yml` with `pace`) kept to `good` or `best` in eight of nine views, at 11 to 16 ms, and to `low` in snow.

For some hours WebKit and Safari needed 42 to 50 in the bay, and Chromium noticed nothing: `invalidateFramebuffer` had been added before each pass to spare the card some reading, and there every
call costs some 2 ms. So measure in both what is meant to be faster (`do=cost`; `do=parts` shows it when even the small passes are dear).

**Reading such numbers**: every number is one frame. An empty page needs 1.5 ms for the wait alone, a single frame with a wait behind it 4 to 7 ms more than it costs, and a card with little
to do slows down: at sixty frames a second its clock says 8 ms for a frame of `least` that costs 3.4 in a row. `judge.js` knows that.

On the card it takes 515 MB in `best`, 255 in `good`, 185 in `low` and 140 in `least` at this size, some 50 more with aircraft or several layers of cloud; 156 and 128 in `low` and `least` on
a telephone. Several weathers over each other take up to 390.

**The start.** With shaders that the browser knows and `'auto'`, the first picture (the edge of space) stood after 1.2 s in Chromium, 1.4 in WebKit and 2.3 in Safari, and
everything after 4.7, 7.2 and 4.8. Meanwhile the page stood still twice for 50 to 60 ms in Chromium, and again and again for 0.1 to 0.6 s in WebKit and Safari. On a first visit
it took 3.6 to 5.7 s in Chromium on that Mac and 10 in Safari until the first picture, 7 to 11 and 18 for all of it: Metal takes a tenth to half a second for each of some sixty
programs. On Windows the largest programs take 2 to 4 s each, beside each other in Chromium, one after the other in Firefox. Without a card it was 17 and 21 s there until the
first picture from high above, 8 of them for drawing a single pattern, which is nothing for a card; what a PC with one needs nobody has seen. That is why they are asked for in
stages, why each is used once before anybody sees it, and why the land is kept.

## What was tried where

| | what drew | |
| --- | --- | --- |
| macOS 15 and 26: Chromium, Playwright's WebKit | the card (Metal) | right in all steps, sixty frames a second in `good` in WebKit |
| macOS 15 and 26: Safari 27 | the card (Metal) | sixty frames a second with `'auto'` and no complaint of WebGL, but nobody has looked at its pictures yet: `toBlob()` gives nothing there, and every second one of the sky's canvas cost the card as well (15 seconds of silence, then its graphics process is thrown away; the sky comes back by itself). `photo` in `try.js` reads them by hand now |
| iPhone 17, simulator, Mobile Safari 26 | the Mac's card (Metal) | right, sixty frames a second |
| Windows Server 2025: Chromium and Firefox | Direct3D 11 without a card | right, and both alike; shaders as on every Windows |
| macOS 15 and 26: Firefox | probably the processor, though it says otherwise | minutes for the patterns alone. `'auto'` is meant to refuse such a browser since then, so that the page keeps its still; not tried there since |
| Android 14 and 16, emulator, Chrome 113 and 133 | the processor | right |
| Linux: Chromium, Firefox, WebKit, WPE and WebKitGTK | the processor | right |

What only these places could show, and is mended: telephones that can draw into half floats and nothing else; cards that promise eight pictures at once and refuse them (everything but the
sky was black in the simulator); a browser that stands still when it is asked too often whether the card is done (Firefox); shaders that Windows took six
seconds to make; trees that were missing in Firefox on Windows and nowhere else.

## What is weak

- The sea is flat: its waves are light and not shape. Below some 30 m above the water one misses their height.
- Houses are one form in many sizes, good from 40 m and a toy from 15 m. The house at the end is built by hand and holds to 10 m.
- Leaves are drawn or not, never half. Right after a jump, or while the camera passes trees close by, their rims sparkle a little until enough has gathered.
- On a very fast way down through clouds their heads are softer than from a slow camera.
- Beyond 110 to 230 km, and from above 45 to 90 km, clouds are a pattern on the earth and no longer bodies.
- `journey` and its stations were made for seed 7. Other seeds give other lands, with places that are only known once the world is there.
- The first visit waits for the shaders. Give a still until `makeSky` is done.
- Never seen on a PC with a real graphics card, on a real telephone or on a television: see below what was tried.

## Licences

Written for Contrail, Apache-2.0. The methods come from papers and talks: Hillaire 2020 (air), Schneider 2015 to 2023 and Wrenninge
2013 (clouds and light that is scattered often), Karis 2014 and Salvi 2016 (a picture from many frames), Jimenez 2014 (glare), Braun
and Willett 2013 (rivers that cut a land), Bruneton 2010 (the sea far away), Crow 1970 and Unterstrasser 2014 (the life of a trail).
