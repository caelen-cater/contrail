# Aircraft and their trails

`shape.js` builds the aircraft, `aircraft.js` paints it, `trail.js` draws the trail, `grain.js` makes the four cubes of noise that trails and weather share, `traffic.js` says who flies by.

**The trail** is a volume that is written down in the trail's own three numbers: how far behind the aircraft, how far to the right, how far up. The first says how old the vapour is
there. `stage(age)` holds its whole life: where the two tubes are, how wide, how dense, how far round each other they have turned, how far they have sunk, how much the vortices swing,
how thick the curtain above them is, and when the band of an old trail takes over and how far the wind has bent it. The life is put into a table of ages once. A second table, a ring of
40 km, holds what differs along the way: where the vortices touch, swells, patches.

A box round the trail is drawn first, only to learn for every pixel where a ray enters it and where it leaves (the largest value is kept: `MAX`). The ray then goes through empty air in
long strides, because the distance to a tube is known, slows down where vapour begins, and gathers light. How much sun is left in a tube is not looked for step by step: a smooth tube has a
formula for it, and only the lumps next to the place are felt for, once or twice.

**An old trail** is a band (`bandAt`): soft and whole in its middle, frayed at its rims into threads that are eight times as long as they are wide. They lie the way the wind blows harder
higher up (`shear`), at a small angle to the trail; `traffic.js` gives every flight a wind of its own. Before that, the two tubes hang in round bags wherever they have touched, at uneven
distances and of uneven depth. Traffic keeps its height over the round earth: an aircraft that is 300 km away flies 7 km below the level of the place that it has crossed. The strides through empty air reckon
with that, with the lean that grows with age and with the bends: a ray that goes along with a trail comes past all of them, and once jumped over the vapour, so that trails ended in mid-air.

A young trail begins a little behind the engines as two thin, clear lines that take some fifteen seconds to become thick, with rims that one sees through. For a camera that flies along with them every ray
of every frame meets other lumps, so there each pixel learns as much as its neighbours (`rushes` in `gather.js`); otherwise the rays showed as a mesh.

After sunset the bags are hardly darker than the curtain that they hang in (`sunny`): lit like the lumps of the day they were a string of beads.

The lumps come from grain that stands still in the air, so they pass, and do not crawl. As a tube grows, one size of grain gives way to the next, twice as wide. What rushes past the
camera is taken from cubes in which the grain has been drawn out along the flight, as far as it goes from one frame to the next: seen from the aircraft a trail streams, seen from the air
it is a cauliflower, and neither flickers. What is finer than a pixel is drawn a pixel wide and that much thinner.

**The aircraft** is made of curved sheets in code (74,000 triangles close by, then 12,500 and 2,700, at last a point as bright as its skin), built a sheet at a time. Windows, doors, seams
and the three streaks are worked out per pixel as shares of the pixel, so they melt away instead of flickering. It has a shadow of its own, knows for every corner how much sky it sees
(found in 40 small pictures at the start), mirrors sky and sea, and its wings give way a little.

`traffic(time, view)` has three sets of airways. `ground` passes near the camera, for a film. `hill` and `above` are what a display shows all day, from its hill and from over the clouds: two ways far
enough for a trail to be a thread that arches across the upper half of the picture, thinner vapour (`strength`), an aircraft every half hour or so, and often none. The wind up there
carries old trails away from the camera, never over it, where a band is a stroke of chalk.

A flight is `{ position, forward, speed, seed }` and, if one likes, `turning` (1/m), `from` and `until`, `life`, `shear` (how much faster the wind blows a metre higher up, across and
along), `strength`, `bold` (wider tubes, for a view from the ground), `wind` and `unseen`. An aircraft that changes its speed has to give `flown`: places follow from the time, and speed
times time is only right as long as the speed stays the same. A turn is drawn as a parabola, which holds for some 25 degrees.

Weak: a trail throws no shadow on clouds or on another trail, and the aircraft none on its own; there is no shimmer of heat behind the engines and no colours in a very young trail near
the sun.

The physics is common knowledge from papers: Crow 1970 (how the two vortices swing and touch), Lewellen and Lewellen 2001 and Unterstrasser 2014 (the life of a trail), Wrenninge 2013 (the
fit for light that is thrown about many times), Schneider 2015 (heaps of noise). The mixing of numbers in the shaders is the one that Jarzynski and Olano give in their paper of 2020.
