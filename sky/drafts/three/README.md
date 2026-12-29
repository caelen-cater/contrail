# The sky, second draft ("three")

It began as three.js with @takram/three-clouds and ended without either. The library is still here for the comparison
(`stock.html`); everything else is some 1300 lines of plain modules and Bruneton's shaders, without a build step and without a dependency.

```js
import { makeSky } from './src/sky.js'

const sky = await makeSky(gl, { weather: { scene: 'fair', seed: 9, wind: [8, 1.5], icy: 0.3 }, sun: [0.52, 0.81, 0.28], quality: 'best' })
sky.size(canvas.width, canvas.height)
sky.draw({ time, view, projection, camera: { position, exposure }, night })   // once in every frame
```

`index.html?shot=cruise&play` plays a shot. The shots are in `src/shots.js`; `sun`, `dusk`, `living` (clouds that come and go,
two minutes in a second), `waiting` (the same as it is on a display), `grey` and `scraps` are more than were asked for.
`&back=6` runs the dive backwards, `&stop=2.9` stops it half way. `sky.draw` needs nothing from the frame before except what
has gathered: it may be called for any time, forwards, backwards or standing still.
`sky.forget()` after a jump. A page that has WebGL objects of its own has to set its own state again afterwards.

## How it works

1. **Weather is a list of towers** (`weather.js`). Every cloud is a low plate with groups of towers on it, all on one base.
   The card adds them up into a volume, the *shell*, that says for every place how many metres deep inside a cloud it is.
   It repeats itself after 32 or 48 km, and the sky is made of it up to the horizon. Then it is bent (`volumes.js`), so that
   no cloud keeps the shape it was built from, and some of its sides are torn. With `living: true` every cloud grows, stands
   and dissolves in its own time, 15 to 45 minutes: the list changes, and the volumes are made anew beside the pictures, two
   floors in a frame, without a jump that can be seen or measured.
2. **A second volume knows the light** (*lamp*): how much cloud lies towards the sun, how much of the sky and of the ground
   a place sees, and how much sun is left. It too is made anew, some floors in a frame, when the sun moves. So shadows on
   the ground, shafts in the air and the inside of thick clouds cost one look each and can never flicker.
3. **The march** (`clouds.js`). Because the shell is a depth in metres, a ray crosses empty air in long steps and slows down
   at a cloud. There round cells in up to twelve sizes, from 400 m to half a metre, push the surface in and out: that is
   the cauliflower. When a ray has gone in, it goes back to the very surface before it looks at the light. That, and a
   march to the sun without any randomness, is why there is no grain to get rid of.
4. **Light**: eight scatterings, each weaker, wider and deeper than the one before, five looks towards the sun close by and
   the volume beyond, light from the sky and back from the ground, darker creases.
5. **Few rays, many frames** (*settle*). A frame has rays for a quarter of the pixels (or a sixteenth). They are put where the
   clouds have moved to, by their distance, the camera's way and the wind. What does not fit its surroundings any more, or
   lay much nearer or farther, is dropped. Averages are taken of light pressed together, without its cover: otherwise
   rims turn dark.
6. **Air**: Bruneton's tables, in the version of @takram/three-atmosphere, made on the card at the start (`air.js`,
   `bruneton.js`). The smooth part of it is drawn at a sixth of the size (*veil*).
7. **The picture** (`picture.js`): sky, sun or moon, stars, ice clouds, ground with the shade of clouds, clouds, vapour that
   passes the lens inside a cloud, glare, film. `ground.js` is only a stand-in for the world below.

The origin of all shaders lies on the ground under the eye, so numbers stay small wherever the camera is; the earth's
curve is in every height. The clouds stand still in the air, and the air moves with the wind: nothing morphs or boils.

## What it costs

Milliseconds for a frame of 1920 x 1080 in Chromium on a hosted Mac (its card says "Apple Paravirtual device", an M1 or M2 that
is shared; the same shot took twice as long whenever a neighbour was busy, so these are from quiet runs; two numbers are
two runs). First with a wait for
the card after every frame, as a page would feel it, then with one wait for eight frames, which is what the card really needs:

| | best | needs | good | low | least | few |
| --- | --- | --- | --- | --- | --- | --- |
| ground-noon | 16.5 | 16.0 | 10.5 | 5.5 | 4.0 | 3.3 |
| ground-evening | 18.8 | 16.6 | | | | |
| cruise | 21.4 | 20.4 | | | 4.3 | 3.2 |
| dive | 22 to 23.5 | 21 to 23.4 | | | | 3.6 to 4.8 |
| close | 37 to 39.5 | 31 to 36.6 | 15.0 | | | 3.6 |
| night | 18.4 | | | | | |
| sun, dusk | 20.0, 18.7 | | | | | |
| grey, scraps | 24.7, 15.3 | | | | | |

WebKit on the same Mac: ground-noon 18, cruise 22, close 36. In the top step the rays take about two thirds, the rest is a full
picture's worth of settling, sky, glare and film.

- **Steps** (`QUALITY` in `sky.js`): `best` looks at a quarter of the pixels in every frame, `good` at a sixteenth, `low`, `least` and
  `few` draw the picture at 2/3, 1/2 and 0.4 of the size as well and enlarge it sharply. All are the same clouds; fewer rays
  only make fine forms softer, and after a jump they take half a second to settle.
- **A card with a tenth of this one's speed** needs about 33 to 36 ms for `few`: 25 to 30 pictures a second in flight. On a
  waiting display clouds move by a fifth of a pixel in a frame, so 15 pictures a second are as good there, and `least` fits.
  Everything follows from time, so any number of pictures a second is right.
- **Start**: 0.4 to 1.4 s, mostly 0.6 to 0.8: tables of the air 0.4 to 0.6, volumes 0.1, ice clouds and shaders 0.2, in pieces between
  which the page can breathe (`pause`). 31 KB with gzip for all of it; nothing is fetched.
- **Clouds that live**: all volumes at once take about 45 ms, so two floors in a frame are less than 1 ms.
- **Flicker**, measured with `e2e/graphics/sheet.py` (what goes and comes back within three frames, of 255): ground 0.14, evening
  0.17, night 0.13, cruise 0.38, close 0.97, of which most is the real motion of fine threads.

## Fitting other things in

`sky.draw(frame, { then(light, clouds) { … } })` is called when the picture is there and before the glare and the film: draw into
`light.buffer`, in light, with `sky.parts`:

- `parts.shader` has `sunAt`, `skyAt`, `airTo`, `shadeAt3` and `cloudsBefore(uv, place)`, which says how much a place is hidden by clouds;
- `parts.given` has the values for its uniforms (functions of `card.js` take them as they are), `parts.defines` its definitions.

`src/example.js` is a ball that does all this: `index.html?shot=ground-noon&ball=600,1100,-3000,250`. A trail that lies behind the
clouds is drawn with its light and its cover times `1 - cloudsBefore`. The world below replaces
`groundAt` and gets its shade from `shadeAt`. `sky.turnTo(sun)` moves the sun; `sky.plan.depth(x, y, z)` tells a camera's path, in
metres, how deep inside a cloud a place is.

## What is weak

- **Weather**: one layer of thick clouds and flat ice clouds above. The scenes are `fair`, `grey` (nearly closed, with light
  between), `scraps`, `deck` (from above) and `large`; a new one is some fifteen lines in `weather.js`. No rain, fog, storm with an
  anvil, or two thick layers over each other yet.
- **The sky repeats** after 32 or 48 km. With `living` clouds nobody will see it; from very high up a trained eye could.
- **Far away** (more than 110 km) the clouds fade into the air, because the tables of the air are not exact there.
- **Very fast flight**: where a near cloud uncovers what lies behind it by more than some ten pixels in a frame, the rim is a
  little ragged for one or two frames, because only a quarter of those pixels have been looked at. It cannot be seen while it
  moves, but in a still of the dive.
- **Inside a cloud** at a kilometre in a second there is white and some passing vapour; the threads only show when one flies
  slowly.
- **The first second**: the tables of the air are two thirds of the start. On a card ten times weaker they take about five
  seconds, or two with `orders: 2`; they do not depend on place or time, so an app should keep them after its first start
  (8 MB of half floats, 256 x 128 x 32). Drawn in software they take minutes: such computers need stills from elsewhere.
- **Memory** on the card at 1920 x 1080, counted, not measured: 150 MB in the top step, 105 of them pictures; 70 MB in step `least`;
  45 MB more for clouds that live.
- `ground.js` is a stand-in, the moon is a white disc, the stars are not the real ones.

## The library as it comes

`stock.html` draws the same shots with @takram/three-clouds 0.7.6 and three 0.188 as they come, under the same air and on the
same film; only the blue noise is made at the start instead of fetched. What was learnt:

- It is a good library for a globe with buildings. For clouds that are looked at, its model is too simple: a flat map says how
  much cloud there is, a noise eats into it, and all clouds share one flat base and one profile. Rims are grain, insides are
  grey, and close by there is nothing: its finest noise has five metres in a voxel and no light of its own size.
- Its upscaling looks at a sixteenth of the pixels with a random start for every ray. In motion that is a swarm of dots at
  every rim, and smears behind clouds (its README says so too).
- Places are measured from the middle of the earth in single floats, which can only tell half a metre apart: too coarse for a
  camera beside a cloud.
- Its start needs a megabyte of files from a server or a second to make them, and it asks for a composer, a depth picture and
  a camera of three.js. 244 KB with gzip, against 31 for this folder.
- It cannot go to Google TV or Apple TV without a browser. The shaders here are plain GLSL ES 3.00, one triangle a pass (one
  pass draws rectangles), no compute, no storage buffers, half floats to draw into; they can be used from GLES 3 as they are and
  go through SPIRV-Cross to Metal.
- Worth taking from it, and taken: Bruneton's air with its corrections for half floats, light as a sum of ever weaker
  scatterings, and the shadow map as a volume (here one that repeats and that nobody has to jitter).

## Licences

Own work under the licence of this repository, except `src/bruneton.js` and the steps in `src/air.js`: Precomputed Atmospheric
Scattering, Copyright (c) 2017 Eric Bruneton and (c) 2008 INRIA (BSD 3-Clause, the notice is in the file), in the version of
@takram/three-atmosphere:

> The MIT License (MIT). Copyright (c) 2024 Shota Matsuda
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
> files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
> modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
> Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice
> shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NON-INFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
> ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Ideas from papers and talks: the sum of ever weaker scatterings (Wrenninge, Kulla and Lundqvist 2013), clouds as distances with
noise on them (Schneider, Nubis, 2022 and 2023), blue noise by void and cluster (Ulichney 1993).
