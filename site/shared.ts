// What the landing page and the page that sends both show: the still skies, the living sky (sky/src) with the scene of
// the display's home screen on it, the type, and the script that picks the sky of this hour before the first picture. Both builds take them
// from here under the same hashed names, so a browser that has been on one page has them at hand on the other, and
// the service's bundle (relay/cloudflare/tools/build.ts) finds one file where both builds have one.
//
//   bun shared.ts <folder>   writes them to <folder>/assets for the page that sends, and prints where each is
import { createHash } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const here = import.meta.dir
const scenes = join(here, '../sky/painted')
const root = join(here, '..')
const home = join(root, 'apps/receiver-linux/ui/screens/sky/scene')

export const hashOf = (...parts: (string | Uint8Array)[]): string => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex').slice(0, 10)
}

export interface Shared {
  /** Every file by the path it is served at, without the first slash. */
  files: Map<string, Uint8Array | string>
  /** `/assets/…` for each file of assets/, by its name there. */
  named: Map<string, string>
  /** The script that runs before the first picture. */
  first: string
  /** The scene's own file. Its parts lie beside it. */
  scene: string
  sceneFolder: string
  /** The living sky: `engine` is sky/src/index.js, and `home` the scene of the display's home screen, which runs on it. */
  engine: string
  home: string
  skyFolder: string
}

export async function shared(): Promise<Shared> {
  const files = new Map<string, Uint8Array | string>()

  // Pictures and type, under names that change when they do.
  const named = new Map<string, string>()
  for (const name of (await readdir(join(here, 'assets'))).sort()) {
    const bytes = new Uint8Array(await Bun.file(join(here, 'assets', name)).arrayBuffer())
    const dot = name.lastIndexOf('.')
    named.set(name, `/assets/${name.slice(0, dot)}.${hashOf(bytes)}${name.slice(dot)}`)
    files.set(named.get(name)!.slice(1), bytes)
  }

  // The scene, file by file: it fetches some of its parts only on a display that needs them, by name.
  const sources = (await readdir(scenes)).filter(name => name.endsWith('.js')).sort()
  const transpiler = new Bun.Transpiler({ loader: 'js', minifyWhitespace: true, target: 'browser' })
  const small = new Map<string, string>()
  for (const name of sources) small.set(name, transpiler.transformSync(await Bun.file(join(scenes, name)).text()))
  const sceneFolder = `assets/sky.${hashOf(...[...small].flat())}`
  for (const [name, code] of small) files.set(`${sceneFolder}/${name}`, code)

  // The living sky as one file, and the maker of its land as another, because that runs in a worker, where the engine
  // looks for it. The scene of the home screen lies beside them as it does on the display. The finished pictures that
  // a display has do not come along: a page has a first picture of its own.
  const living = new Map<string, string>()
  const engine = await Bun.build({ entrypoints: [join(root, 'sky/src/index.js')], minify: true, target: 'browser' })
  const maker = await Bun.build({ entrypoints: [join(root, 'sky/src/world/make/worker.js')], minify: true, target: 'browser' })
  if (!engine.success || !maker.success) throw new AggregateError([...engine.logs, ...maker.logs], 'the sky did not build')
  living.set('sky/index.js', await engine.outputs[0]!.text())
  living.set('sky/make/worker.js', await maker.outputs[0]!.text())
  if (!living.get('sky/index.js')!.includes('./make/worker.js')) throw new Error('the sky looks for the maker of its land in another place now')
  for (const name of (await readdir(home)).filter(name => name.endsWith('.js')).sort()) living.set(`screens/sky/scene/${name}`, transpiler.transformSync(await Bun.file(join(home, name)).text()))
  living.set('screens/sky/stills/list.js', 'export default []\n')
  const skyFolder = `assets/living.${hashOf(...[...living].flat())}`
  for (const [name, code] of living) files.set(`${skyFolder}/${name}`, code)

  const built = await Bun.build({ entrypoints: [join(here, 'src/first.ts')], minify: true, target: 'browser' })
  if (!built.success) throw new AggregateError(built.logs, 'the first script did not build')
  const code = await built.outputs[0]!.text()
  const first = `/assets/first.${hashOf(code)}.js`
  files.set(first.slice(1), code)

  return {
    files, named, first, scene: `/${sceneFolder}/scene.js`, sceneFolder,
    engine: `/${skyFolder}/sky/index.js`, home: `/${skyFolder}/screens/sky/scene/scene.js`, skyFolder,
  }
}

/** The skies that the page that sends begins with, before the living one and where there is none. They are its own: apps/web/tools/skies.mjs. */
const FIRST_SKIES = /^sky-(dawn|day|gold|dusk|night)-(tall|wide)\.webp$/
const FIRST = join(root, 'apps/web/skies')

if (import.meta.main) {
  const out = process.argv[2]
  if (!out) throw new Error('bun shared.ts <folder>')
  const all = await shared()
  const wanted = (path: string): boolean => path.startsWith(all.skyFolder) || path === all.first.slice(1)
  const skies: Record<string, string> = {}
  for (const name of (await readdir(FIRST)).sort()) {
    const sky = FIRST_SKIES.exec(name)
    if (!sky) continue
    const bytes = new Uint8Array(await Bun.file(join(FIRST, name)).arrayBuffer()), path = `/assets/${name.replace('.webp', `.${hashOf(bytes)}.webp`)}`
    all.files.set(path.slice(1), bytes)
    skies[`${sky[1]}-${sky[2]}`] = path
  }
  const font = all.named.get('contrail-sans.woff2')!
  const kept = new Set([font, ...Object.values(skies)].map(path => path.slice(1)))
  for (const [path, body] of all.files) {
    if (!kept.has(path) && !wanted(path)) continue
    await mkdir(dirname(join(out, path)), { recursive: true })
    await Bun.write(join(out, path), body)
  }
  console.log(JSON.stringify({ font, first: all.first, scene: all.home, skies }))
}
