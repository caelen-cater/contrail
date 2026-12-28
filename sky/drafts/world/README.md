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
world.prepare(frame)     // its own small pictures (waves, shadows); binds framebuffers of its own
gl.bindFramebuffer(...)  // yours: high dynamic range and depth, several samples a pixel if you can
world.draw(frame)        // land, water, and everything on them. Depth is tested and written; clear it before
```

- `air = { source, values(frame) }`. `source` is GLSL with the four functions (`sunAt`, `skyAt`, `airTo`, `shadeAt`), the uniforms `eye, sunTo, moonTo, exposure`, and three more functions that the stand-in has: `skyIn(direction)`, the sky's light from a direction, for what water and glass mirror; `moonAt(at)`; and `level(v)`. `values(frame)` are the uniforms. `stand/air.js` is a complete example.
- **Colours are written times `camera.exposure`.** A moonlit field is a hundred thousand times darker than a sunlit one and would be lost in 16 bits.
- `world.stand(x, z, above)` turns a place on the map into the engine's metres. The earth is round: 26 km from the origin, where the town lies, the ground is 54 m lower than at the origin and "up" is a quarter of a degree off. **An engine has to know that**, or its horizon does not meet the sea's (see `level` in `stand/air.js`).
- `world.land` holds the places: `home` (with `look`, the way its window faces), `hill` (for the display's own view), `town`, `places`. `descent(u, world, size)` in `stand/shots.js` is the flight from 10,600 m to the window for u from 0 to 1. It is a function of `u` alone, so it can hang on a scroll bar and runs backwards as well. The sun sets on the way down.
- `world.screen` is the texture on the display in the house. Give it any `{ texture, target }`.
- `near` should grow with the height of the eye (`shots.js` does it), or far hills fight over depth.

## How it works

`make/` runs in a worker and knows nothing of a page.

- `land.js`, `erode.js`: a plateau with hills and mountains is cut by water on nested grids (262 km in cells of 512 m, 65 km in cells of 64 m) with the implicit solution of the stream power law by Braun and Willett (2013). Then the sea rises 19 m into the valleys: that makes the inlets.
- `rivers.js` follows the water, `town.js` finds a sheltered shore, lays streets along and across the slope, lines them with houses, builds a quay and a pier. `roads.js` puts villages where people would and joins them by the cheapest way.
- `make.js` writes five maps, each four times as wide as the one before (2 m to 512 m a cell): height, distance to the water's edge, distance to paving, where people live, light of lamps.

`draw/` puts it on the screen.

- **Ground** (`ground.js`): a quadtree of tiles whose corners slide into the next coarser size, so nothing pops. Fields are not a picture: each pixel works out which field it is in by cutting the land in two again and again (`common.js`), and knows its distance to each hedge. Lines are laid over the pixel's own footprint, so they are sharp close by and turn into tone far away without sparkling. Where a pixel covers more than about 20 m, a picture of the whole land, painted once at the start, takes over with the card's own filter.
- **Water** (`water.js`) is part of the same mesh and shader, so the shore is one clean edge. Four tiles of 48 waves each; next to the slope its square is kept, so the sea stays as rough as it was when waves melt into a pixel (Bruneton, Neyret, Holzschuch, 2010). Close by, sunlight breaks into single flashes.
- **Shadows** (`world.js`): how high the shadow of land, houses and woods reaches above each point, map by map from the coarse to the fine. Renewed only when the sun has moved.
- **Trees** (`trees.js`) grow leaf by leaf at the start and are drawn from 64 sides into a book of pictures. Up to 100 m away the real leaves are drawn.
- **Lamps** (`lights.js`) are points whose light is shared over at least one pixel, so they cannot flicker. The water shows each quay lamp as a streak worked out from the slopes of the waves.
- **The house** (`home.js`): the light of its room is worked out in the worker for every corner of every surface.
