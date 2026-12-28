// What the landing page and the page that sends both show: the still skies, the live scene of the display's home
// screen, the type, and the script that picks the sky of this hour before the first picture. Both builds take them
// from here under the same hashed names, so a browser that has been on one page has them at hand on the other, and
// the service's bundle (relay/cloudflare/tools/build.ts) finds one file where both builds have one.
//
//   bun shared.ts <folder>   writes them to <folder>/assets for the page that sends, and prints where each is
import { createHash } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const here = import.meta.dir
const scenes = join(here, '../apps/receiver-linux/ui/screens/sky/scene')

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

  const built = await Bun.build({ entrypoints: [join(here, 'src/first.ts')], minify: true, target: 'browser' })
  if (!built.success) throw new AggregateError(built.logs, 'the first script did not build')
  const code = await built.outputs[0]!.text()
  const first = `/assets/first.${hashOf(code)}.js`
  files.set(first.slice(1), code)

  return { files, named, first, scene: `/${sceneFolder}/scene.js`, sceneFolder }
}

/** The skies that stand in for the live one, which is all the page that sends shows of them. */
const FIRST_SKIES = /^sky-(dawn|day|gold|dusk|night)-(tall|wide)\.webp$/

if (import.meta.main) {
  const out = process.argv[2]
  if (!out) throw new Error('bun shared.ts <folder>')
  const all = await shared()
  const wanted = (path: string): boolean => path.startsWith(all.sceneFolder) || path === all.first.slice(1)
  const skies: Record<string, string> = {}
  for (const [name, path] of all.named) {
    const sky = FIRST_SKIES.exec(name)
    if (sky) skies[`${sky[1]}-${sky[2]}`] = path
  }
  const font = all.named.get('contrail-sans.woff2')!
  const kept = new Set([font, ...Object.values(skies)].map(path => path.slice(1)))
  for (const [path, body] of all.files) {
    if (!kept.has(path) && !wanted(path)) continue
    await mkdir(dirname(join(out, path)), { recursive: true })
    await Bun.write(join(out, path), body)
  }
  console.log(JSON.stringify({ font, first: all.first, scene: all.scene, skies }))
}
