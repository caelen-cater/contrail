# Sky, engine one

A draft of the new sky: a renderer of our own in plain WebGL 2, without a library and without a build step. The air, the clouds, the light in them and a floor are worked out anew for every frame, in three dimensions, from the time and a seed. Nothing is fetched while it runs: every texture is made on the graphics card at the start. All of it together is 27 KB when it is bundled and compressed.

Open `index.html?shot=ground-noon&play` from any web server. The shots are in `shots.js`: `ground-noon`, `ground-evening`, `cruise`, `dive`, `close`, `night`. More words for the address: `quality=good` or `weak`, `scale=0.75` (a smaller canvas), `sun=high,around`, `place=x,z` (where in the field of clouds), `land=x,z` (over which ground), `haze=`, `seed=`, `trail` (an aircraft's trail, best with `ground-evening` after 40 seconds), `bench` (what a frame costs), `part=x,y,width` (a piece of the picture, enlarged).

## How it works

`engine/sky.js` takes a scene and draws it. In this order:

1. **Air** (`air.js`), after Hillaire 2020: tables for what light gets through and for light that is scattered many times; then, for the place of the camera, the whole dome of the sky, the air in front of the camera at 32 distances, and the light that comes from the sky and the ground out of six directions at eight heights.
2. **Clouds** (`grow.js`, `clouds.js`). At the start a field of clouds is grown as heaps of balls: plumes that rise beside each other from one height, with heads on their shoulders and smaller heads on theirs. The field is 32 km wide and repeats. The balls are melted into a volume that says for every point how many metres it is to the nearest cloud, bent a little so that nobody can tell that they were balls. Because it knows distances, a ray crosses empty sky in a few long steps and creeps only along a rim. A coarse grid beside it knows how far a ray may go where the balls no longer reach. Two sizes of tiled noise carve that shape: round heads with creases where a cloud grows, torn wisps where it dissolves, calm underneath. Slow waves over the land let the clouds grow and shrink as the wind carries them through.
3. **Light in the clouds.** A second, coarser volume holds for every point how much cloud there is towards the sun and how much of the sky and of the ground it can see. It is right for any height of the sun, for the clouds, for the ground, for the air and for anything else in the scene (`shadeAt`). It follows the sun one layer in a frame. Close to a point four more samples towards the sun find the shade of the smallest heads. Scattered light: two lobes that die away with depth, one broader one, and light that has been scattered often, which falls with the depth as it does in a thick cloud (one over it, not an exponential) and depends on how squarely the sun meets the rim.
4. **From few rays a whole picture** (`picture.js`). A frame sends a ray for every fourth pixel (every ninth on the lower steps) and shifts them a little each time. The picture so far is carried along with the camera and with the wind, by the distance of the cloud in each place, and held within what the neighbours say now. What the clouds keep from the air (shafts, dusk under a deck) comes out of the same pass.
5. **Behind the clouds** (`ground.js`, `heaven.js`): a coast with fields, woods, rivers and a sea that glitters; the sun, the moon, stars, threads of ice.
6. **Lens and film**: glare, an eye that adapts a little to what it sees (worked out from this very frame, so it never lags), a film curve, and noise against bands. In a cloud, vapour passes the lens.

Where the camera stands still, the lower steps make a new sky only with every fourth or sixth frame, one pass of it in a frame, and move the clouds on with the wind in between. That is the display's own case.

A frame that is no neighbour of the last one is drawn with sixteen passes at once, so a still is as good as a film, and it does not matter where a flight stops or which way it goes.

## How to fit it in

    const engine = sky(canvas, { seed, weather, quality, parts })
    await engine.ready()          // makes everything in small pieces between the frames of the page
    engine.draw({ time, camera: { position, forward, up, fov, exposure }, key: { towards, light }, wind, place, land, haze, ice, night })

Another part of the scene (aircraft, trails) is a function in `parts`; `engine/example.js` is one, a trail of soft puffs. It is called when sky and clouds are in the picture, with all values and textures of the frame and the tools of `gl.js`, and draws into the same half-float target. `SCENE` in `picture.js` is the text its shaders begin with. It has

- `vec3 sunAt(vec3 at)`, `vec3 skyAt(vec3 at, vec3 normal)`: light that arrives, as irradiance
- `vec4 airTo(vec3 at)`, `vec3 leftOf(vec3 at)`: what the air adds on the way, and what it leaves of three colours
- `float shadeAt(vec3 at)`: the shadow of the clouds
- `float cloudsLeave(vec3 at)`: what the clouds leave of something at that point

A better ground replaces `groundAt()` in `ground.js`.

Metres, y up, the origin on the ground under the camera's start, a round earth.

The frame that the lead describes (matrices, sun, moon, night, exposure) maps onto this one to one: `key` is whichever of sun and moon lights the scene, `night` brings out the stars and makes the light a moon.

## What it costs

Measured in Chromium on GitHub's hosted Mac (an M1 as a virtual machine that others share, so the same frame differs by a third from run to run). Every frame waits for the card. A page that draws next to nothing takes 2.7 ms there, which is in all of these numbers.

| Step | Canvas | Camera stands still | Camera moves |
| --- | --- | --- | --- |
| `full`: 1/4 of the rays, 144 steps, shafts | 1920x1080 | 21 to 29 ms | 22 to 29 ms |
| `good`: 1/9 of the rays, a new sky every 4 frames | 1920x1080 | 5 to 9 ms on average | 15 to 20 ms |
| `weak`: 1/9 of the rays, no shafts, every 6 frames | 1440x810 | 4 to 6 ms on average | about 10 ms |
| `weak` | 1152x648 | 3 to 4.5 ms on average | |
| `weak` | 960x540 | | 6 to 9 ms |

Of a `full` frame about half is the march through the clouds, a third the passes at the size of the display. WebKit on the same machine is as fast (21 to 24 ms, `weak` 5 ms).

**On a card with a tenth of this speed** the numbers say, and nobody has tried: `weak` at 1152x648 should need 15 to 30 ms for a frame on average while the camera stands still. That is at the edge for 30 frames a second and too much for a computer that is to stay quiet. There the display should draw 15 to 20 frames, or a smaller canvas; the wind is made up for between two skies, so fewer frames cost little. A dive on such a card needs a canvas of 960x540 or less, or a film.

The first picture stands after 1.5 to 3 seconds on that Mac, shaders and volumes included. On a card with a tenth of the speed expect ten or more. `ready()` does this in small pieces, so the page stays usable.

Memory on the card at 1920x1080: about 165 MB on the full step, about 80 MB on the weak one at three quarters of the size.

## What is weak

- A camera that moves needs every pass in every frame. On weak built-in graphics that is only smooth on a canvas of half the size; nothing in here changes the size by itself yet.
- There are only heaps: fair weather, towers, broken decks, and ice above. Closed grey layers, rain and storms with an anvil are missing. They need other shapes in `grow.js` and a second kind of rim.
- Everything stands on one height, and the field repeats after 32 km. Slow waves hide it from the ground and mostly from an aircraft.
- One light at a time, sun or moon. The change between them would work out the light of all clouds at once, a hitch of a tenth of a second or more, and has to be hidden or spread. The sky after sunset has not been looked at.
- Another weather means another field, which takes as long as the start. Two of them would have to be faded over.
- In fast flight thin rims shimmer by one or two in a hundred, and what comes into the picture anew is soft for a few frames.
- Shadows on the ground come from a volume with cells of 128 metres and are softer than real ones.
- The ground is a stand-in. Seen from less than about 500 metres it is blurred.

## For GLES 3 and Metal

The shaders are plain GLSL ES 3.00: no extension but drawing into half floats. A port needs the small passes of `picture.js` and `air.js`, the march, and the making of the volumes, about as much code around the shaders as `gl.js`, `sky.js` and `grow.js` have now (some 350 lines).

## Licences

Written for Contrail, Apache-2.0. The methods are from papers and talks: Hillaire 2020 (air), Schneider 2015 to 2023 (clouds from maps and noise, distance volumes), Wrenninge 2013 (light scattered many times), Karis 2014 and Salvi 2016 (a picture from many frames), Jimenez 2014 (glare). No code was copied from them. The blue noise tile was made with the void and cluster method. The whole-number hash is the last step of MurmurHash3 and the dice in `grow.js` are mulberry32, both in the public domain.
