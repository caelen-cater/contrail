# An aircraft and its trail

A draft for the new sky, in plain WebGL 2 without a build step: an airliner, the trail it leaves as vapour in three
dimensions, and small things in the air (snow, rain, drizzle, ice crystals, the inside of a cloud). Everything follows
from the time and a seed. Nothing is loaded, nothing is kept from frame to frame.

`index.html?shot=beside` plays a shot in any browser. The shots are in `stand/shots.js`, `&quality=best|good|plain|least`
sets the step, `?shot=look&age=20&far=120&round=60` shows a trail of any age from any side and
`?shot=round` the aircraft alone. `&count=1` shows instead of light how many strides, looks and lit steps each ray took.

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
out along the flight, as far as it goes from one frame to the next, and is twice as long to begin with: seen from the
aircraft a trail streams, seen from the air it is a cauliflower, and neither flickers. The same drawn-out grain makes the fibres of an old trail, whose lumps the wind has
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

Trails are drawn in the order of the list, so the farther one comes first. One aircraft that changes its speed has to give
`flown`, and weather in a changing wind `carried` and `steady`: places follow from the time, and speed times time is only
right as long as the speed stays the same. A turn is drawn as a parabola, which holds for some 25 degrees.

The same shaders need only ES 3.0: 2D and 3D textures of 8 bits, half floats to draw into with the largest value kept
(`MAX` blending), no loops that depend on anything a phone would refuse.

## What it costs

The middle of 172 frames at 1920x1080, in milliseconds, on the Apple card of a hosted Mac (macos-26, Chromium), for the
whole picture. The stand-in sky and the aircraft alone take about 8 of them. The card is shared with others, so there are
two numbers: two runs, 20 minutes apart. Between them the grain for what rushes past was changed, which `along` does not
use; most of the difference is probably the card, but that was not tried separately.

| Shot | best, a ray for every pixel | good, for every 4th | plain, for every 9th | least, for every 16th |
| --- | --- | --- | --- | --- |
| beside | 20, 21 | 15, 19 | 12, 12 | |
| behind | 42, 50 | 15, 20 | 11, 13 | 11, 11 |
| ground | 30, 35 | 13, 14 | 10, 12 | |
| crystals (12 seconds behind it, 60 m away) | 45, 50 | 18, 22 | 13, 14 | 13, 12 |
| along (2 minutes old, 400 m away, all of the picture) | 107, 146 | 44, 69 | 25, 27 | 18, 20 |

These are middles. The slowest twentieth of the frames took up to six times as long, also with nothing but the stand-in to
draw, so on this card nothing can be said about how even the frames come. In step best: above 19 and 20, evening 24 and 25, night 19, snow, rain and drizzle 15, inside a cloud 35
and 36. An earlier version was measured in WebKit on the same Mac too: good, along 54, behind 17, ground 14. Everything is
ready after 1.1 to 1.8 seconds, the first picture and the stand-in included. By their sizes the aircraft's meshes take
3 MB on the card and the grain 13 MB.

Vapour is soft, so in still pictures good is hard to tell from best. Least loses the small lumps and shows a few broken
rims far away; half a second of it, looked at frame by frame, moves as steadily as good. A trail that fills the picture is
what costs. For built-in graphics, on which nothing was measured, start with least for close views and good for the view
from the ground, and choose by measuring. If that is not enough, an old trail could be kept in a volume that lies still in
the air and is renewed slice by slice, because nothing in it changes quickly. That is an idea, not a part of this draft.

## What is weak

- Seen from the aircraft, what streams past is smoother than it is. That keeps it from flickering at 30 pictures a second, but
  a film with a very short shutter shows more lumps.
- The curtain above the vortices is the least certain part: against the light it can look like flames.
- A trail throws no shadow on clouds or on another trail, and the aircraft none on its own trail.
- No heat shimmer behind the engines, and no colours in a very young trail near the sun, which real ones sometimes have.
- White paint in light from straight behind the camera looks flat. Light from the side or ahead suits it.
- Rain does not wet or splash. Its veils hang in one steady wind.
- Tried on Apple's card (Chromium and WebKit), in software (SwiftShader) and in WebKit on Linux (Mesa). Not on Intel, AMD,
  Mali or Adreno, and not on a real television.

## Where it comes from

All of it is written for Contrail, Apache-2.0, without foreign code, pictures or models. The physics is common knowledge from
papers: Crow 1970 (how the two vortices swing and touch), Lewellen and Lewellen 2001 and Unterstrasser 2014 (the life of a
trail), Wrenninge 2013 (the fit for light that is thrown about many times), Schneider 2015 (heaps of noise for clouds). The
mixing of numbers in the shaders (`pcg`) is the one that Jarzynski and Olano give in their paper of 2020.
