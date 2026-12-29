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
  plumes with heads on their shoulders, a dark foot, and above 8200 m ice, whose heads turn into threads.
- **Thin sheets** (`ice.js`) are one picture that repeats: crystals that fall out of small tufts and stay behind in slower air. The light in them is the
  light of thin clouds: some goes straight through, the rest is thrown forward, the farther aside the more often it was thrown. So the
  sun grows a glow, then is a blurred disc, and then is gone. Ice adds the ring at 22 degrees and brighter patches beside a low sun.
- **Below a closed cover** there is one more light, `seepAt`: what comes through the clouds, almost without colour. Land, sea, air and lower clouds ask for it
  through the same functions as ever.
- **Fog, far rain and shafts** (`mist.js`) are one pass over the finished picture that knows how far away each pixel is. A bank is cut into slabs, a shaft is a
  leaning column: how much of them lies on a ray is a formula, so there is no grain and there are no bands. Rain and snow hang in curtains,
  one behind the other: where more falls it is darker, and through the gaps comes the light of what lies behind. Shafts hang under the tallest
  clouds of a layer and go with them. Where the sun stands behind the camera there is a rainbow in them, 42 degrees from its shadow. **Drops and flakes** near by are in `motes.js`.
- **Lightning** (`lightning.js`) is a light within the storm: what lies between it and the place where one looks at the cloud dims it, so towers show their
  inside. One discharge in seven seconds at most, sometimes with a weaker second one, never more than two in a second.
- **Snow and rain on the land** are one function, `weathered(colour, how much stays, where it goes first)` in `../sky.js`, which ground, roofs, trees and grass call.
- **Heaven** (`heaven.js`, `almanac.js`): sun and moon stand where the almanac puts them, the horns of the moon follow from the sun, its face is turned as it is
  seen from there. 4103 stars with their colours, five planets at the most, and the Milky Way with its great rift. A star is a point of the
  picture's own size, however large the picture is.
- **Change**: clouds that go shrink, those that come grow, sheets and rain fade, and how far one sees changes as the light that is lost in a metre does. The
  volumes of the coming clouds are made beside the pictures while nothing of them is to be seen yet.

`node --test sky/test/*.test.js` checks names, reports, changes, lightning and almanac without a graphics card.

## Where things come from

Own work, Apache-2.0, except the data: the stars are the Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991, free of rights; from
tdc-www.harvard.edu, packed by `../../tools/stars.py`), the face of the moon is a small copy of NASA's map from the Lunar Reconnaissance Orbiter (public
domain). The formulae for sun and moon are the short ones of the Astronomical Almanac, those for the planets Standish's table (JPL). The
Milky Way is drawn from numbers set by hand, not from a photograph.
