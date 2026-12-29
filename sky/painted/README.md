# The painted sky

The first sky of Contrail's home screen: one fragment shader that paints a whole sky, slowly, into a picture, and lines for the trails over it. The displays for Linux, Windows, Android and the web have the sky in three dimensions instead (`../`). This one stays as it is, because one app is a port of it that is held to it by its tests:

- **Apple TV, iPhone, iPad and Mac** (`apps/apple/ContrailKit/Sources/ContrailSky`): `node apps/apple/scripts/sky-shader.mjs` translates the shaders to Metal, and `sky-fixtures.mjs` writes the numbers for the tests

When that one has the new sky, this folder can go.

It runs on WebGL 1. `scene.js` has a default export `scene(host, { lite, onLook })`, which is what `apps/receiver-linux/ui/screens/sky/README.md` describes for a scene.
