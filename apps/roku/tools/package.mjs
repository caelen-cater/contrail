// Makes dist/contrail-roku.zip, which can be side-loaded or uploaded to Roku's developer dashboard, and leaves
// what is in it in dist/channel. Roku does not take a package of more than 4 MB.
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const zip = join(root, 'dist/contrail-roku.zip')
const staging = join(root, 'dist/channel')
const LIMIT = 4_000_000

const manifest = Object.fromEntries(readFileSync(join(root, 'channel/manifest'), 'utf8').split('\n').filter((line) => line.includes('=')).map((line) => line.split(/=(.*)/).slice(0, 2)))
for (const [key, value] of Object.entries(manifest)) {
  if (value.startsWith('pkg:/') && !existsSync(join(root, 'channel', value.slice(5)))) throw new Error(`${key} in the manifest names ${value}, which is not there`)
}
const version = ['major_version', 'minor_version', 'build_version'].map((key) => manifest[key]).join('.')

rmSync(join(root, 'dist'), { recursive: true, force: true })
const { rokuDeploy } = createRequire(import.meta.url)('roku-deploy')
await rokuDeploy.createPackage({ rootDir: join(root, 'channel'), files: ['**/*'], stagingDir: staging, retainStagingDir: true, outDir: join(root, 'dist'), outFile: 'contrail-roku.zip' })

const size = statSync(zip).size
if (size > LIMIT) throw new Error(`The package has ${size} bytes, and Roku takes ${LIMIT}`)
const files = readdirSync(staging, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
console.log(`Contrail ${version}: ${files.length} files, ${(size / 1e6).toFixed(2)} MB of the 4 MB that Roku takes. ${zip}`)
