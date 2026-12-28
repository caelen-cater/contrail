/**
 * Puts together what the installer brings along: our programs, Microsoft's runtime for them, and the licences of
 * everything. GStreamer is not in there. The installer fetches it from GStreamer's own packages, by a list that this
 * writes, of exactly the files that our programs need and their hashes.
 *
 *   bun apps/desktop/packaging/windows/stage.ts <folder with our programs> <folder of GStreamer> <folder to make>
 *
 * Next to the folder, with `.list` after its name, comes that list, and with `.nsh` one of all files, for the
 * uninstaller. The folder of GStreamer is the one of `get-gstreamer.ps1`, for the texts of the licences. The folder of
 * the C++ runtime is `VC_RUNTIME`, or found through Visual Studio.
 */
import { spawnSync } from 'bun'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { plugins, projects, RECIPES, runtime, windows } from './libraries.ts'
import { imports } from './pe.ts'
import { gstreamer, line, type Packed, VERSION } from './wheels.ts'

const [built, installed, out] = process.argv.slice(2)
if (!built || !installed || !out) throw new Error('stage.ts <folder with our programs> <folder of GStreamer> <folder to make>')
const root = fileURLToPath(new URL('../../../..', import.meta.url))
const PROGRAMS = ['contrail.exe', 'contrail-receiver.exe']
/** Reads websites with TLS, for the plugin `soup`. */
const TLS = 'lib/gio/modules/gioopenssl.dll'

if (!readFileSync(new URL('get-gstreamer.ps1', import.meta.url), 'utf8').includes(`'${VERSION}'`)) throw new Error(`the programs are not built with GStreamer ${VERSION}`)
const theirs = await gstreamer(`${out}.packages`)
/** What the installer brings, by where it goes, and what it fetches. */
const ours = new Map<string, string>()
const fetched = new Map<string, Packed>()
const used = new Set<string>()
const wrong = new Set<string>()

/** `avcodec` for `avcodec-61.dll`, and `glib-2.0` for `glib-2.0-0.dll`. */
const plain = (name: string) => name.toLowerCase().replace(/\.dll$/, '').replace(/-x64$/, '').replace(/^(?!lib(?:crypto|ssl)|orc-0\.4$|pcre2-8$)(.+)-\d+$/, '$1')

/** Which other files this one needs. */
function follow(name: string, file: Buffer): void {
  for (const wanted of imports(name, file)) {
    if (windows.test(wanted) || ours.has(wanted) || fetched.has(wanted)) continue
    if (runtime.includes(wanted)) {
      ours.set(wanted, join(visualRuntime(), wanted))
      continue
    }
    const library = theirs(`bin/${wanted}`)
    if (!library) {
      wrong.add(`${name} needs ${wanted}, and there is none`)
      continue
    }
    const project = Object.entries(projects).find(([, { libraries }]) => libraries.test(plain(wanted)))?.[0]
    if (!project) {
      wrong.add(`${wanted}, which ${name} needs, is not in libraries.ts. Look at its licence first`)
      continue
    }
    used.add(project)
    fetched.set(wanted, library)
    follow(wanted, library.bytes)
  }
}

let found: string | undefined
function visualRuntime(): string {
  if ((found ??= process.env['VC_RUNTIME'])) return found
  const where = join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft Visual Studio/Installer/vswhere.exe')
  const glob = String.raw`VC\Redist\MSVC\**\x64\Microsoft.VC*.CRT\vcruntime140_1.dll`
  const { stdout } = spawnSync([where, '-latest', '-products', '*', '-find', glob])
  const last = stdout.toString().split(/\r?\n/).filter(line => line && !line.includes('onecore')).at(-1)
  if (!last) throw new Error('there is no C++ runtime. Install Visual Studio with its C++ tools, or set VC_RUNTIME')
  return (found = dirname(last))
}

for (const program of PROGRAMS) {
  ours.set(program, join(built, program))
  follow(program, readFileSync(join(built, program)))
}
for (const plugin of Object.keys(plugins)) {
  const name = `lib/gstreamer-1.0/gst${plugin}.dll`
  const file = theirs(name)
  if (!file) throw new Error(`GStreamer has no plugin ${plugin}`)
  // Every plugin says its licence in a word of its own. FFmpeg says it in a sentence, and leaves the GPL out only if it is built so.
  if (file.bytes.includes('\0GPL\0')) wrong.add(`the plugin ${plugin} is under the GPL`)
  fetched.set(name, file)
  follow(name, file.bytes)
}
for (const [name, { bytes }] of fetched) {
  if (/^(av|sw)[a-z]+-\d+\.dll$/.test(name) && !bytes.includes('license: LGPL version')) wrong.add(`${name} is not under the LGPL alone`)
}
const tls = theirs(TLS)
if (!tls) throw new Error('GStreamer has nothing for TLS')
fetched.set(TLS, tls)
follow(TLS, tls.bytes)
// Their code is in the plugins, which are files of their own.
for (const project of ['gst-plugins-good-1.0', 'gst-libav-1.0', 'gst-plugins-rs', 'glib-networking', 'libvpx']) used.add(project)

if (wrong.size) throw new Error([...wrong].join('\n'))

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
for (const [to, from] of ours) copyFileSync(from, join(out, to))
writeFileSync(join(out, 'Licences.txt'), licences().replaceAll(/\r?\n/g, '\r\n'))
writeFileSync(`${out}.list`, list())
writeFileSync(`${out}.nsh`, removal([...ours.keys(), ...fetched.keys(), 'Licences.txt']))
const size = (sizes: number[]) => `${(sizes.reduce((sum, one) => sum + one, 0) / 1e6).toFixed(1)} MB`
const all = [...fetched.values()]
console.log(`${ours.size} files with ${size([...ours.values()].map(path => statSync(path).size))} come along, and ${all.length} with ${size(all.map(({ bytes }) => bytes.length))} are fetched, as ${size(all.map(({ packed }) => packed))}`)

/** By archive, for `crates/fetch`. */
function list(): string {
  const urls = new Set([...fetched.values()].map(({ url }) => url))
  return [...urls].flatMap(from => [`@${from}`, ...[...fetched].filter(([, { url }]) => url === from).map(([to, file]) => line(file, to))]).join('\n') + '\n'
}

/** For the uninstaller: each file, and then the folders if they are empty. */
function removal(names: string[]): string {
  const place = (path: string) => `"$INSTDIR\\${path.replaceAll('/', '\\')}"`
  const folders = new Set(names.flatMap(name => name.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))))
  const inside = [...folders].sort((a, b) => b.length - a.length)
  return [...names.map(name => `Delete ${place(name)}`), ...inside.map(folder => `RMDir ${place(folder)}`), ''].join('\r\n')
}

function licences(): string {
  const rule = `\n${'='.repeat(64)}\n`
  const text = (path: string) => readFileSync(join(root, path), 'utf8')
  const parts = [
    `Contrail\n\n${text('LICENSE')}`,
    `The typefaces Mona Sans and Mona Sans Mono\n\n${text('design/fonts/LICENSE-Mona-Sans.txt')}`,
    `Libraries

These are the work of others, and are not part of Contrail. While it installed, Contrail's
installer fetched them for you from where the GStreamer project publishes them, unchanged:

${[...new Set([...fetched.values()].map(({ url }) => url))].map(url => `  ${url}`).join('\n')}

Each is a file of its own next to the program, and anyone may replace one with another
version. Below is the source that each was built from. The recipes for that, with the changes
that GStreamer makes to some of them, are at
${RECIPES}

${[...used].sort().map(name => `${name} ${projects[name]!.version}\n  Licence: ${projects[name]!.licence}\n  Source:  ${projects[name]!.source}`).join('\n')}

Microsoft Visual C++ Runtime (${runtime.join(', ')})
  Licence: https://visualstudio.microsoft.com/license-terms/`,
  ]
  const seen = new Map<string, string>()
  for (const name of [...used].sort()) {
    const folder = join(installed!, 'share/licenses', projects[name]!.texts ?? name)
    if (!existsSync(folder)) throw new Error(`there is no text of the licence of ${name}`)
    for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
      const path = join(folder, file)
      // In `bins` is what goes with programs that are not in here.
      if (!statSync(path).isFile() || /^bins\b|README-LICENSE-INFO/.test(file)) continue
      const content = readFileSync(path, 'utf8').trim()
      const same = seen.get(content)
      seen.set(content, same ?? name)
      parts.push(`${name}: ${file}\n\n${same ? `The same text as for ${same}.` : content}`)
    }
  }
  for (const crate of ['contrail-desktop', 'contrail-receiver', 'contrail-fetch']) parts.push(`Inside ${crate}\n\n${notices(crate)}`)
  return parts.join(rule)
}

/** The licences of the crates in one of our programs. The shell needs minutes for that on Windows, so it is kept. */
function notices(crate: string): string {
  const kept = `${out}.${crate}.txt`
  if (existsSync(kept) && statSync(kept).mtimeMs > statSync(join(root, 'Cargo.lock')).mtimeMs) return readFileSync(kept, 'utf8')
  const { stdout, success, stderr } = spawnSync([sh(), 'core/notices.sh', crate, 'x86_64-pc-windows-msvc'], { cwd: root })
  if (!success) throw new Error(`the licences of ${crate}: ${stderr}`)
  writeFileSync(kept, stdout)
  return stdout.toString()
}

/** Git brings a shell to Windows. The one in the system folder belongs to Linux. */
function sh(): string {
  return process.platform === 'win32' ? join(process.env['ProgramFiles'] ?? '', 'Git/bin/sh.exe') : 'sh'
}
