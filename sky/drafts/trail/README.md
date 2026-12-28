# An aircraft and its trail

A draft for the new sky, in plain WebGL 2 without a build step: an airliner, the trail it leaves as vapour in three
dimensions, and small things in the air (snow, rain, drizzle, ice crystals, the inside of a cloud). Everything follows
from the time and a seed. Nothing is loaded, nothing is kept from frame to frame.

`index.html?shot=beside` plays a shot in any browser. The shots are in `stand/shots.js`, `&quality=best|good|plain`
sets the step, `?shot=look&age=20&far=120&round=60` shows a trail of any age from any side and
`?shot=round` the aircraft alone.

| File | What it is |
| --- | --- |
| `trail.js` | The trail. `makeTrails(gl, { air, grain, quality })`, then `draw(frame, flights, scene)` |
| `aircraft.js`, `shape.js` | The aircraft and its form. `makeAircraft(gl, { air })`, then `draw(frame, flights, into)` and `shine(frame, flights)` for its lights |
| `motes.js` | `makeMotes(gl, { air, grain })`, then `fall(frame, weather, scene)` and `through(frame, cloud, scene)` |
| `noise.js` | The four cubes of grain that the trail and the weather share, made on the card at the start |
| `gl.js` | Programs, textures, matrices |
| `stand/` | A stand-in for the engine: air, sea, a flat field of clouds, tone. Not part of the draft |

## How it works

**The trail** is a volume that is written down in the trail's own three numbers: how far behind the aircraft, how far to
the right, how far up. The first says how old the vapour is there. `stage(age)` holds its whole life: where the two tubes
are, how wide, how dense, how far round each other they have turned, how far they have sunk, how much the vortices swing,
how thick the curtain above them is, and when the band of an old trail takes over and how far the wind has bent it. The
life is put into a table of 512 ages once. A second table, a ring of 40 km, holds what differs along the way: where the
vortices touch, swells, patches.

A box round the trail is drawn first, only to learn for every pixel where a ray enters it and where it leaves. The ray
then goes through empty air in long strides, because the distance to a tube is known, slows down where vapour begins, and
gathers light. How much sun is left at a place in a tube is not looked for step by step: a smooth tube has a formula for
it, and only the lumps next to the place are felt for, once or twice. Light that is thrown about many times is a fit of
three falling curves.

The lumps come from grain that stands still in the air, so they pass, and do not crawl. As a tube grows, one size of grain
gives way to the next, twice as wide. What rushes past the camera is taken from cubes in which the grain has been drawn
out along the flight, over more than two frames: seen from the aircraft a trail streams like silk, seen from the air it is
a cauliflower, and neither flickers. The same drawn-out grain makes the fibres of an old trail, whose lumps the wind has
sheared. What is finer than a pixel is drawn a pixel wide and that much thinner.

**The aircraft** is made of curved sheets in code (74,000 triangles close by, then 12,500 and 2,700, at last a point as
bright as its skin). Windows, doors, seams and the three streaks are worked out per pixel as shares of the pixel, so they
melt away instead of flickering. It has a shadow of its own, knows for every corner how much sky it sees (found in 40
small pictures at the start), mirrors sky and sea, and its wings give way a little.

**Small things** sit in boxes of air round the camera that repeat without a seam. Each is drawn as long as the way it goes
while the picture is taken, soft when it is close to the glass and never thinner than a pixel, only fainter. Behind them
hang seven sheets of the same weather that fall in the same direction.

## How to fit it in

Give it the four functions of the common ground as `air = { glsl, values(frame) }`: the GLSL text and what it needs. Two
more are used if the text has them: `vec3 skyTo(vec3 at, vec3 way)`, how bright the surroundings are in a direction, which
the paint and the engines mirror, and `float cloudsLeave(vec3 at)`, how much the clouds before a place let through, for an
engine that draws its clouds first. The units: `sunAt` is the light on a surface that faces the sun, `skyAt` how bright a
white, matt surface is in the light of everything else, so white in the sun is `sunAt / pi + skyAt`. An engine whose
`skyAt` gives irradiance adds `#define skyAt(a, n) (skyAt(a, n) / 3.14159)` after its text.

A frame needs besides the common ground `camera.moves`, the camera's speed in metres a second, and uses `step`.
A flight is `{ position, forward, speed, seed }` and, if one likes, `turning` (1/m), `from` and `until` (how many seconds
behind it its trail begins and ends), `life`, `shear` (how much faster the wind blows a metre higher up, across and
along), `strength`, `bold` (wider tubes, for a view from the ground), `wind` and `unseen` (the aircraft is long gone).

The order: sky and clouds, `aircraft.draw` and `shine` into colour with depth, then `trails.draw` with
`scene = { frame, depth, near, far }`, where `depth` can be looked up and is not part of `frame`, then the weather. The
trail reads the depth and stops at what stands in it. It lays itself over what is there, so clouds in front of a trail
are either drawn after it or answer `cloudsLeave`.

The same shaders need only ES 3.0: 2D and 3D textures of 8 bits, half floats to draw into with the largest value kept
(`MAX` blending), no loops that depend on anything a phone would refuse.
