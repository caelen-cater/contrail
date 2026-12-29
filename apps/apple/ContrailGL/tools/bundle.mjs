// One script out of many: JavaScriptCore knows no modules. The entry's exports end up in `Contrail`.
import { resolve } from 'node:path'

const root = resolve(import.meta.dir, '../../../..')
/** The page of the apps has the scene and the engine beside it once an app is built. Here they are where the repository has them. */
const BESIDE = { './scene/scene.js': 'apps/receiver-linux/ui/screens/sky/scene/scene.js', './engine/index.js': 'sky/src/index.js' }

export async function bundle(entry, into) {
  const beside = { name: 'beside', setup(build) { build.onResolve({ filter: /^\.\/(scene|engine)\// }, ({ path, importer }) => BESIDE[path] && importer.endsWith('assets/sky/page.js') ? { path: resolve(root, BESIDE[path]) } : undefined) } }
  const { success, logs, outputs } = await Bun.build({ entrypoints: [entry], format: 'esm', target: 'browser', minify: { whitespace: true, syntax: false, identifiers: false }, plugins: [beside] })
  if (!success) throw new Error(logs.join('\n'))
  const text = (await outputs[0].text()).replaceAll('import.meta.url', "''"), at = text.lastIndexOf('export{'), names = text.slice(at + 7, text.indexOf('}', at)).split(',').map(one => { const [inner, outer = inner] = one.trim().split(/\s+as\s+/); return `${outer}: ${inner}` })
  if (/\bimport\s*\(/.test(text)) throw new Error('Something is still fetched while it runs')
  await Bun.write(into, `const Contrail = (() => {\n${text.slice(0, at)}\nreturn { ${names.join(', ')} }\n})();\nglobalThis.Contrail = Contrail\n`)
}
