# Clouds

Thick clouds, in up to four layers over each other. `weather/kinds.js` says what a kind of weather is made of, `volumes.js` makes the volumes of it, `clouds.js` sends the rays.

1. **Weather is a list of bodies.** The card adds the bodies of a layer up into a volume, the *shell*, that says for every place how many metres deep inside a cloud it is. It repeats
   itself after 32 or 48 km, and the large weather (`far.js`) thins it where it is better, so that nobody sees that. Then it is bent, so that no cloud keeps the shape it was built from.
   Clouds may live: each grows, stands and dissolves in its own time, and the volumes are made anew beside the pictures, two floors in a frame.
2. **A second volume knows the light**, the *lamp*: how much cloud lies towards the sun, how much of the sky and of the ground a place sees, how much sun is left. It is made anew when
   the sun moves. So shadows on the ground, shafts in the air and the inside of thick clouds cost one look each and cannot flicker.
3. **The march.** Because the shell is a depth in metres, a ray crosses empty air in long steps and slows down at a cloud. There round cells in up to twelve sizes, from 400 m to half a
   metre, push the surface in and out. When a ray has gone in, it goes back to the very surface before it looks at the light. That, and a way to the sun without any randomness, is why
   there is no grain to get rid of.
   The shell says a second thing of every place: from -1, a head that boils, over 0, a side that has come to rest, to 1, a shred. Small cells sit only on the crowns of heads that boil;
   what rests is round and smooth, what dissolves is thin and torn. Water grows with the height over the foot, so an underside is soft and one comes out of it by degrees.
4. **Light**: eight scatterings, each weaker, wider and deeper than the one before; a few looks towards the sun close by and the volume beyond; light from the sky and back from the
   ground, which a small table of each frame knows (`TONES_MAKE`); darker creases. Against the sun light goes on mostly forwards however often it is thrown: that is the bright rim. When the
   sun is low or gone, the sky where it set lights clouds from the side. A closed cover is lighter where it is thinner, for miles.
5. **Thin vapour** hangs about clouds that stand on a level foot: over the gaps between them, along their foot, and for one who comes out of them, below it. It lies at five heights only,
   so a ray asks for it once where it goes through each of them (`mistAt`), and it is as near or far as what the ray has met by then.
6. **Few rays, many frames** (*settle*). They are put where the clouds have moved to, by their distance, the camera's way and the wind of their layer. What does not fit its surroundings
   any more, or lay much nearer or farther, is dropped. What the nine rays round about a pixel say (their mean, how far they differ, how far away the cloud is) counts less the farther off they
   are, and nothing where they leave the nine. With the nearest or the brightest of them, which change from one square of three pixels to the next, clouds came apart in squares as soon as anything moved. Averages are taken of light pressed together, without its cover: otherwise rims turn dark.
7. **From the edge of space** there is only the pattern on the earth. It has a small program of its own, so that a flight that begins up there need not wait for the large one.

The clouds stand still in the air, and the air moves with the wind: nothing morphs or boils. `volumes.depth` tells a camera's path how deep inside a cloud a place is.

Ideas from papers and talks: the sum of ever weaker scatterings (Wrenninge, Kulla and Lundqvist 2013), clouds as distances with noise on them (Schneider, Nubis, 2022 and 2023), blue
noise by void and cluster (Ulichney 1993). An earlier try with a ready-made library for clouds showed why this is written by hand: a flat map with noise eaten into it has rims of grain
and nothing to show from close by, and its upscaling was a swarm of dots in motion.

**What it costs.** Three things that were measured on Macs, where counting looks into volumes said otherwise. A table inside of a program (`float hangs[5]`) that a loop looks into cost one
to two milliseconds a frame, more than all the vapour that it was for: there is none in the march any more. Rays run in groups of 32 that wait for each other, so the longest of them counts.
And a thing that a ray does at every second step only saves little, because its neighbour does it at the others. The work on looks of December 2026 left most views as dear as they were
(milliseconds, `good`, 1920 by 1080, both on one machine; before, now): the display's hill 9.7, 9.6; a fair day 5.8, 5.9; beside an aircraft 19.0, 19.4; down through a deck 13.8, 15.1;
the bay 11.1, 12.5. `sky/tools/before.sh` sets ten older skies beside the one of now, to see with which of them a view became dearer.
