# The sky, second draft ("three")

It began as three.js with @takram/three-clouds and ended without either. The library is still here for the comparison
(`stock.html`); everything else is about 1000 lines of plain modules, without a build step and without a dependency.

```js
import { makeSky } from './src/sky.js'

const sky = await makeSky(gl, { weather: { scene: 'fair', seed: 9, wind: [8, 1.5], icy: 0.3 }, sun: [0.52, 0.81, 0.28], quality: 'best' })
sky.size(canvas.width, canvas.height)
sky.draw({ time, view, projection, camera: { position, exposure }, night })   // once in every frame
```

`index.html?shot=cruise&play` plays a shot. The shots are in `src/shots.js`; `sun`, `dusk`, `living` (clouds that come and go,
two minutes in a second) and `waiting` (the same as it is on a display) are more than were asked for. `sky.draw` needs nothing
from the frame before except what has gathered: it may be called for any time, forwards, backwards or standing still.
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

@NUMBERS@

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

@WEAK@

## The library as it comes

@STOCK@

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
