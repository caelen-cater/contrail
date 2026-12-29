# The world below

A temperate coast made out of one number: hills that rivers have cut, an estuary with a harbour town, fields and hedges, woods, villages, farms, roads with cars, boats with wakes, a sea, and at the edge of the town one house with a large window and a display on the wall. It is one place, right from 10,600 m down to 25 m, by day and by night.

Plain WebGL 2, ES modules, no build step, nothing fetched, no pictures: everything is made at the start.

```
index.html?shot=high|descent|bay|house|night|strip-noon|strip-evening|strip-night      plays by itself
index.html?shot=free&at=-420,70,160&look=60,-14&sun=265,9&exposure=1.4                 look around (metres from the town, bearing, height)
        &step=0..3    what the card is given        &skip=trees,houses,...   leave parts out, to measure them
```

## Using it

```js
import { World } from './world.js'
const world = new World(gl, { air, step: 2, seed: 7 })   // starts to build at once
await world.ready                                        // about 5 s in a worker; the page itself is never held up for more than a few frames
// every frame, with the frame of the common ground:
world.prepare(frame, true)   // its own small pictures (waves, shadows); binds framebuffers of its own. `true`: the shadows
                             // follow the sun one map a frame. Without it, all at once, for a film or a still
gl.bindFramebuffer(...)      // yours: high dynamic range and depth, with several samples a pixel if you can afford them
world.draw(frame, samples)   // land, water, and everything on them. Depth is tested and written; clear it before
```

- `air = { source, values(frame) }`. `source` is GLSL with the four functions (`sunAt`, `skyAt`, `airTo`, `shadeAt`), the uniforms `eye, sunTo, moonTo, exposure`, and three more functions that the stand-in has: `skyIn(direction)`, the sky's light from a direction, for what water and glass mirror; `moonAt(at)`; and `level(v)`. `values(frame)` are the uniforms. `stand/air.js` is a complete example.
- **Colours are written times `camera.exposure`.** A moonlit field is a hundred thousand times darker than a sunlit one and would be lost in 16 bits.
- `world.stand(x, z, above)` turns a place on the map into the engine's metres. The earth is round: 26 km from the origin, where the town lies, the ground is 54 m lower than at the origin and "up" is a quarter of a degree off. **An engine has to know that**, or its horizon does not meet the sea's (see `level` in `stand/air.js`).
- `world.land` holds the places: `home` (with `look`, the way its window faces), `hill` (for the display's own view), `town`, `places`. `descent(u, world, size)` in `stand/shots.js` is the flight from 10,600 m to the window for u from 0 to 1. It is a function of `u` alone, so it can hang on a scroll bar and runs backwards as well. The sun sets on the way down.
- `world.screen` is the texture on the display in the house. Give it any `{ texture, target }`.
- What is drawn last blends on top of the picture (wakes, the pane of the window, lamps). It leaves blending off, depth writing on and no vertex array bound.
- `near` should grow with the height of the eye (`shots.js` does it), or far hills fight over depth.

## How it works

`make/` runs in a worker and knows nothing of a page.

- `land.js`, `erode.js`: a plateau with hills and mountains is cut by water on nested grids (262 km in cells of 512 m, 65 km in cells of 64 m) with the implicit solution of the stream power law by Braun and Willett (2013). Then the sea rises 19 m into the valleys: that makes the inlets.
- `rivers.js` follows the water, `town.js` finds a sheltered shore, lays streets along and across the slope, lines them with houses, builds a quay and a pier. `roads.js` puts villages where people would and joins them by the cheapest way.
- `make.js` writes five maps, each four times as wide as the one before (2 m to 512 m a cell): height, distance to the water's edge, distance to paving, where people live, light of lamps. `worker.js` packs them as the card wants them, together with the noise for soil and grass and the finished triangles of the house.

`draw/` puts it on the screen.

- **Ground** (`ground.js`): a quadtree of tiles whose corners slide into the next coarser size, so nothing pops. Fields are not a picture: each pixel works out which field it is in by cutting the land in two again and again (`common.js`), and knows its distance to each hedge. Lines are laid over the pixel's own footprint, so they are sharp close by and turn into tone far away without sparkling. Where a pixel is about as wide as a cell of the picture of the whole land (8, 32 and 128 m, painted once at the start by the same function), that picture takes over with the card's own filter.
- **Water** (`water.js`) is part of the same mesh and shader, so the shore is one clean edge. Four tiles of 48 waves each; next to the slope its square is kept, so the sea stays as rough as it was when waves melt into a pixel (Bruneton, Neyret, Holzschuch, 2010). Close by, sunlight breaks into single flashes.
- **Shadows** (`world.js`): how high the shadow of land, houses and woods reaches above each point, map by map from the coarse to the fine. Renewed only when the sun has moved.
- **Trees** (`trees.js`) grow leaf by leaf at the start and are drawn from 64 sides into a book of pictures. Up to 100 m away the real leaves are drawn.
- **Lamps** (`lights.js`) are points whose light is shared over at least one pixel, so they cannot flicker. The water shows each quay lamp as a streak worked out from the slopes of the waves.
- **The house** (`home.js`): the light of its room is worked out in the worker for every corner of every surface.

## What it costs

| step | samples | maps | memory | bay | house | night | descent | land from 300 m |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3, nothing is spared | 4 | 1024 | 279 MB | 35 to 40 | 37 | 42 to 49 | 37 to 40 | 43 |
| 2, ordinary computers | 4 | 1024 | 279 MB | 30 | 29 | 36 | 34 | 40 |
| 1, small ones and a display that runs for weeks | none | 512 | 87 MB | 19 | 20 | | | 26 |
| 0, the least that is still this place | none | 512 | about 75 MB | 18 | | | | |

Milliseconds for a whole frame at 1920 by 1080 on the graphics card of a hosted Mac (an M1 behind a virtual machine, about as quick as good built-in graphics), stand-in included. **With four samples a pixel, 13.6 ms of them are the stand-in's own**: the tables of the air, the sky, the samples in 16 bit colour, the tone curve. So the world itself costs about 22 to 35 ms at step 3 and 15 to 27 at step 2. From 10,600 m it is 7 to 13 ms at step 3, in the display's view 5 to 11 (18 to 24 for the whole frame). The same Mac was up to a quarter slower from one run to the next, so take the numbers as ranges.

Most of it is the ground (18 of 23 ms over the bay): working out the fields for each pixel close by. `world.how.procedural`, `taps` and `reach` move that cost, and so does the size of the picture (two thirds of it are less than half the pixels; not measured). The trees take 2 to 10 ms, the houses 1, the lamps of a night 2.

A weak card gets step 1 at two thirds of the size, or a still: the page can draw one frame with step 3 and leave it.

Time at the start: 3 to 6 s in the worker, then about 0.3 s of handing over, spread over a dozen frames; the longest single piece of work for the page is 5 to 30 ms. The card paints the picture of the land meanwhile in 48 pieces. For a second visit the worker's answer could be kept in IndexedDB (50 MB, 12 MB for step 1).

JavaScript for a frame: 6 ms on a busy four-core server with the profiler on, so less on a desktop, in some 370 draw calls, most of them patches of trees.

Tried in Chromium (Metal on the Mac, SwiftShader and lavapipe on Linux) and in WebKit on Linux, drawn in software at step 1. Not in Firefox, not in WebView2.

## What is weak

- The sea is flat. Its waves are light, not shape, so below about 30 m above the water one misses their height, and by day it mirrors the sky but neither boats nor houses.
- Houses throw shadows in cells of 2 m: soft and a little round when one stands closer than 80 m. Single trees and woods do better.
- All houses are one form with a lower part at the back here and there. Good from 40 m, a toy from 15 m. The house at the end is built by hand and holds to 10 m.
- Four kinds of trees, one season (early summer), no people, no animals.
- By day there are no towns further away than 33 km from the middle of the near land, only fields; at night their lamps are there.
- Cliffs are steep grass and rock, not walls. 130 km away the picture of the land ends; the air hides it.
- Cars pass through each other where roads meet.
- Seen for minutes from the display's hill, the only things that move are the light on the water, boats and cars, some of them a pixel wide. That is right, but the sky has to do the rest.
- Not tried: iPhone, Android and television apps. For them the maps (`prepared()` in `worker.js`) can be written to a file and the shaders taken over; what they need beyond GLSL ES 3.00 is rendering to 16 bit floats.

## Sources

Written for Contrail, Apache-2.0. Methods, not code, from: J. Braun and S. Willett, *A very efficient O(n), implicit and parallel method to solve the stream power equation* (2013); S. Hillaire, *A Scalable and Production Ready Sky and Atmosphere Rendering Technique* (2020), for the stand-in air; E. Bruneton, F. Neyret, N. Holzschuch, *Real-time Realistic Ocean Lighting* (2010), for the mirror of a rough sea; R. Brucks' octahedral impostors; F. Strugar's continuous level of detail for the mesh. No maps, no pictures.
