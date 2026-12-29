# The painted sky

The first sky of Contrail's home screen: one fragment shader that paints a whole sky, slowly, into a picture, and lines for the trails over it. The displays for Linux, Windows and the web have the sky in three dimensions instead (`../`). This one stays as it is, because two apps are ports of it that are held to it by their tests:

- **Android TV** (`apps/android/sky`): `node apps/android/tools/sky.mjs` takes the shaders and the moon's map from here
- **Apple TV, iPhone, iPad and Mac** (`apps/apple/ContrailKit/Sources/ContrailSky`): `node apps/apple/scripts/sky-shader.mjs` translates the shaders to Metal, and `sky-fixtures.mjs` writes the numbers for the tests

When both have the new sky, this folder can go.

It runs on WebGL 1. `scene.js` has a default export `scene(host, { lite, onLook })`, which is what `apps/receiver-linux/ui/screens/sky/README.md` describes for a scene.
