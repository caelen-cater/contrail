# The world below

A temperate coast made out of one number: hills that rivers have cut, an estuary with a harbour town, fields and hedges, woods, villages, farms, roads with cars, boats with wakes, a
sea, and at the edge of the town one house with a large window and a display on the wall. One place, right from 10,600 m down to the window, by day and by night.

`make/` runs in a worker and knows nothing of a page. The same seed gives the same land on every machine; `make.js` takes 3 to 4 s of one core for it, for maps of 512 cells.

- `land.js`, `erode.js`: a plateau with hills and mountains is cut by water on nested grids (262 km in cells of 512 m, 65 km in cells of 64 m) with the implicit solution of the stream
  power law by Braun and Willett (2013). Then the sea rises 19 m into the valleys: that makes the inlets.
- `rivers.js` follows the water, `town.js` finds a sheltered shore, lays streets along and across the slope, lines them with houses, builds a quay and a pier. `roads.js` puts villages
  where people would and joins them by the cheapest way.
- `make.js` writes five maps, each four times as wide as the one before (2 to 512 m a cell with 1024 cells): height, distance to the water's edge, distance to paving, where people live,
  light of lamps. `worker.js` packs them as the card wants them, together with the noise for soil and grass and the finished triangles of the house.

- `keep.js` keeps what was made in the browser's own store (IndexedDB, some 6 MB, for maps of 512 cells), so that a second visit has its land after a tenth of a second. Whoever
  changes what comes out of `make/` counts `VERSION` in `make.js` up; `test/land.test.js` asks for it.

`draw/` puts it on the screen.

- **Ground**: a quadtree of tiles whose corners slide into the next coarser size, so nothing pops. Fields are not a picture: each pixel works out which field it is in by cutting the land
  in two again and again (`common.js`), and knows its distance to each hedge. Lines are laid over the pixel's own footprint, so they are sharp close by and turn into tone far away.
  From some distance on the land is a picture, painted once in 48 pieces (`paint` in `world.js`).
- **Water** is part of the same mesh and shader, so the shore is one clean edge. Next to the slope of the waves its square is kept, so the sea stays as rough as it was when waves melt
  into a pixel (Bruneton, Neyret and Holzschuch 2010).
- **Shadows**: how high the shadow of land, houses and woods reaches above each point, map by map from the coarse to the fine, renewed only when the sun has moved.
- **Trees** grow leaf by leaf at the start and are drawn from 64 sides into a book of pictures. Close by the real leaves are drawn.
- **Lamps** are points whose light is shared over at least one pixel, so they cannot flicker. The water shows each quay lamp as a streak worked out from the slopes of the waves.
- **The house**: the light of its room is worked out in the worker for every corner of every surface.

`world.stand(x, z, above)` turns a place on the map into metres of the picture: the earth is round, and 26 km from the origin, where the town lies, the ground is 54 m lower and "up" is a
quarter of a degree off. `world.land` holds the places. `world.how` says what a step costs and gives: `procedural`, `taps` and `reach` move the cost of the ground, which is most of it.

Weak: houses throw shadows in cells of 2 m, soft and a little round from closer than 80 m; there are four kinds of trees, one season, no people and no animals; by day there are no towns
farther than 33 km from the middle, at night their lamps are there; cliffs are steep grass and rock; cars pass through each other where roads meet.
