# The weather

Every kind of sky, the true one of a time and a place, and the slow change from one to the next.

```js
import { almanac, change, weather, WEATHERS } from '…/sky/src/index.js'

weather('mackerel', { seed: 3 })                                       // by name: WEATHERS has them all
weather({ code: 61, cloud: 100, low: 90, mid: 100, high: 20, wind: { speed: 22, from: 240 }, temp: 9, sight: 7000 }, { seed })   // by what a service measures
change(from, to, share)                                                // what lies between two of them, 0 to 1
sky.draw({ time, camera, weather: change(a, b, x), ...almanac(new Date(), 52.5, 13.4) })
```

`index.html?shot=w-storm&hour=evening` shows one from the hill (`hour`: noon, morning, evening, low, dusk, night), `&to=rain` turns it into another
within four seconds, `&report={"code":3,"mid":90}` takes the numbers of a service, `shot=heaven&date=2026-08-12T22:00Z&lat=48&lon=0&look=190,38` the
real sky of a time and a place.

## What a weather is

A plain object. Nobody has to write one by hand, but whoever wants to may.

| | |
| --- | --- |
| `layers` | up to four layers of thick cloud, made with `layer(kind, { seed, base, amount, tall, living, less, rains, faster, aside })`. `kinds.js` has the kinds: cumulus, stratocumulus, stratus, nimbostratus, scud, altocumulus, storm, deck. `less` shrinks its clouds, in metres, until they are gone; `rains` is how many of its tallest clouds rain |
| `sheets` | up to three thin sheets, made with `sheet(kind, { share, high })`: hooks (mares' tails), threads, veil (with a halo), glass (an altostratus) |
| `falls` | `[{ kind: 'rain' \| 'snow' \| 'drizzle', amount }]`, drops and flakes near the camera |
| `veil` | the same far away: `{ sight, curtains, from, white }`, how far one sees in it, how uneven it is, from how high it falls |
| `fog` | a bank: `{ top, uneven, sight, patchy }`. It lies at a height over the sea, so valleys fill and hills stand out of it |
| `haze`, `wet`, `lying`, `lightning` | dust and mist in all of the air (1 is clean), how wet the land is, how much snow lies on it, how much lightning there is (0 for people who want less motion) |
| `wind`, `way` | metres a second to the east and to the south; a weather whose wind changes says itself how far the air has come |

## How it is drawn

- **Thick clouds** are lists of bodies (`kinds.js`). The card adds them up into a volume of depths, which `../clouds/` draws. Every layer has floors of its own
  in one pair of volumes, its own size of heads, softness, thickness and wind. A thunderstorm is made of the same bodies, twice as large:
  plumes with heads on their shoulders, a dark foot, and above 8200 m ice: one smooth sheet of broad cushions that lie deep in each other, which comes apart into threads only at its rims and its end. The ice is a wedge: flat on top, three kilometres thick at the pillar, and its underside rises towards rims that
  reach over half the sky; under it stand towers as tall as the pillar's shoulders, so from the side the storm is a mountain and has no stem. From the hill it stands
  thirty kilometres out, left of the middle. The next ones, which are the same again, stay out of sight.
- **Thin sheets** (`ice.js`) are one picture that repeats: crystals that fall out of small tufts and stay behind in slower air, along threads that follow a wind which turns and swings (a second
  picture says which way it lies where), so that no two bundles of them stay side by side for long. A fair day has a patch or two of them and much empty sky. Seen from near its own height a sheet
  would be a stack of level lines, so it is not there for who comes near, and by moonlight it is a breath before the stars. The light in them is the
  light of thin clouds: some goes straight through, the rest is thrown forward, the farther aside the more often it was thrown. So the
  sun grows a glow, then is a blurred disc, and then is gone. Ice adds the ring at 22 degrees and brighter patches beside a low sun.
- **Below a closed cover** there is one more light, `seepAt`: what comes through the clouds, almost without colour. Land, sea, air and lower clouds ask for it
  through the same functions as ever.
- **Fog, far rain and shafts** (`mist.js`) are one pass over the finished picture that knows how far away each pixel is. A bank is cut into slabs, a shaft is a
  leaning column: how much of them lies on a ray is a formula, so there is no grain and there are no bands. Rain and snow hang in curtains,
  one behind the other: where more falls it is darker, and through the gaps comes the light of what lies behind, the most of it low over the horizon towards the sun, where the cover is thinner. Shafts hang under the tallest
  clouds of a layer and go with them, and are dark where their cloud takes the sky from them. Where the sun stands behind the camera there is a rainbow in them, 42 degrees from its shadow. **Drops and flakes** near by are in `motes.js`.
- **A rainy day** is a broken field of dark rolls, at the height where rolls lie on any day, under the grey cloud that rains, so its underside has form, and the curtains hang before the light gaps low over the
  horizon. **Fog** has nothing over it but a pale sheet that leaves a disc of the sun: a bank a little higher than the hill, its top uneven, so that only trees and rises near by stand out of the white.
- **Lightning** (`lightning.js`) is a light within the storm: what lies between it and the place where one looks at the cloud dims it, so towers show their
  inside. One discharge in seven seconds at most, sometimes with a weaker second one, never more than two in a second.
- **Snow and rain on the land** are one function, `weathered(colour, how much stays, where it goes first)` in `../sky.js`, which ground, roofs, trees and grass call.
- **Heaven** (`heaven.js`, `almanac.js`): sun and moon stand where the almanac puts them, the horns of the moon follow from the sun, its face is turned as it is
  seen from there. 4103 stars with their colours, five planets at the most, and the Milky Way with its great rift. A star is a point of the
  picture's own size, however large the picture is.
- **Change**: clouds that go shrink, those that come grow, sheets and rain fade, and how far one sees changes as the light that is lost in a metre does. The
  volumes of the coming clouds are made beside the pictures while nothing of them is to be seen yet.

## What it costs

Milliseconds a frame at 1920 by 1080 on a hosted Mac with an M-series chip and a shared, virtual card (December 2026), with the world below and a camera that
stands still, six frames in one go and divided by six. The same machine varies by a quarter from run to run.

| | best | good | low | least |
| --- | --- | --- | --- | --- |
| fair | 10.3 | 6.7 | 4.3 | 2.7 |
| rolls | 9.8 | 5.9 | 4.0 | 2.6 |
| mackerel | 10.6 | 5.1 | 3.7 | 2.3 |
| storm | 12.2 | 7.0 | 5.5 | 2.9 |
| showers | 14.4 | 8.6 | 6.0 | 3.4 |
| rain | 17.2 | 11.8 | 8.1 | 4.6 |
| snow | 17.1 | 11.5 | 7.0 | 4.6 |

Every kind at the step `good`: hooks 4.3, clear 4.5, overcast 4.7, threads 4.7, mackerel 5.1, halo 5.1, scraps 5.6, glass 5.8, rolls 5.9, heaped 6.6, fair 6.7, mist 6.7, deck 6.9, storm 7.0, fog 7.8, broken 8.3, showers 8.6, drizzle 10.6, snow 11.5, rain 11.8, downpour 11.8, flurries 13.1.

What makes a wet day dear is what lies over the whole picture: curtains and drops in the air (not quite twice a fair day's cost in all). Closed covers
are cast with fewer rays and without looking for the sun, and water does not mirror them. During a change both weathers are drawn, so for that while it
costs about as much as the two together.

## What is weak

- Rain and snow cost nearly twice a fair day, and are over the budget of the weakest step.
- Measured on a shared Mac only: not on a PC, a telephone or a television.
- Every storm of one seed has the same form. One can fly beside its tower and through it, but it was looked at mostly from outside.
- There is no hail, no dust storm, no northern lights, and no lightning that strikes the ground: a storm glows from within.
- A change within seconds closes a cover in about one of them. Within minutes nobody sees it.

`node --test sky/test/*.test.js` checks names, reports, changes, lightning and almanac without a graphics card.

## Where things come from

Own work, Apache-2.0, except the data: the stars are the Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991, free of rights; from
tdc-www.harvard.edu, packed by `../../tools/stars.py`), the face of the moon is a small copy of NASA's map from the Lunar Reconnaissance Orbiter (public
domain). The formulae for sun and moon are the short ones of the Astronomical Almanac, those for the planets Standish's table (JPL). The
Milky Way is drawn from numbers set by hand, not from a photograph.
