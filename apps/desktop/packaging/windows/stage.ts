/**
 * Puts the programs and the libraries that they need into one folder, as the installer lays it out, with the licences
 * of all of it. Next to the folder, with `.nsh` after its name, comes the list of the files for the uninstaller.
 *
 *   bun apps/desktop/packaging/windows/stage.ts <folder with our programs> <folder of GStreamer> <folder to make>
 *
 * The folder of the C++ runtime is `VC_RUNTIME`, or found through Visual Studio.
 */
import { spawnSync } from 'bun'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { plugins, projects, runtime, windows } from './libraries.ts'
import { imports } from './pe.ts'

const [built, gstreamer, out] = process.argv.slice(2)
if (!built || !gstreamer || !out) throw new Error('stage.ts <folder with our programs> <folder of GStreamer> <folder to make>')
const root = fileURLToPath(new URL('../../../..', import.meta.url))
const PROGRAMS = ['contrail.exe', 'contrail-receiver.exe']
/** Reads websites with TLS, for the plugin `soup`. */
const TLS = 'lib/gio/modules/gioopenssl.dll'

const libraries = new Map(readdirSync(join(gstreamer, 'bin')).filter(name => /\.dll$/i.test(name)).map(name => [name.toLowerCase(), name]))
/** What goes where, and which licences come with it. */
const files = new Map<string, string>()
const used = new Set<string>()
const wrong = new Set<string>()

/** `avcodec` for `avcodec-61.dll`, and `glib-2.0` for `glib-2.0-0.dll`. */
const plain = (name: string) => name.toLowerCase().replace(/\.dll$/, '').replace(/-x64$/, '').replace(/^(?!lib(?:crypto|ssl)|orc-0\.4$|pcre2-8$)(.+)-\d+$/, '$1')

function follow(path: string): void {
  for (const wanted of imports(path)) {
    if (windows.test(wanted) || files.has(wanted)) continue
    if (runtime.includes(wanted)) {
      files.set(wanted, join(visualRuntime(), wanted))
      continue
    }
    const name = libraries.get(wanted)
    if (!name) {
      wrong.add(`${basename(path)} needs ${wanted}, and there is none`)
      continue
    }
    const project = Object.entries(projects).find(([, { libraries }]) => libraries.test(plain(name)))?.[0]
    if (!project) {
      wrong.add(`${name}, which ${basename(path)} needs, is not in libraries.ts. Look at its licence first`)
      continue
    }
    used.add(project)
    files.set(wanted, join(gstreamer!, 'bin', name))
    follow(join(gstreamer!, 'bin', name))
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
  files.set(program, join(built, program))
  follow(join(built, program))
}
for (const plugin of Object.keys(plugins)) {
  const path = join(gstreamer, 'lib/gstreamer-1.0', `gst${plugin}.dll`)
  if (!existsSync(path)) throw new Error(`GStreamer has no plugin ${plugin}`)
  // Every plugin says its licence in a word of its own. FFmpeg says it in a sentence, and leaves the GPL out only if it is built so.
  if (readFileSync(path).includes('\0GPL\0')) wrong.add(`the plugin ${plugin} is under the GPL`)
  files.set(`lib/gstreamer-1.0/gst${plugin}.dll`, path)
  follow(path)
}
for (const [name, path] of files) {
  if (/^(av|sw)[a-z]+-\d+\.dll$/.test(name) && !readFileSync(path).includes('license: LGPL version')) wrong.add(`${name} is not under the LGPL alone`)
}
files.set(TLS, join(gstreamer, TLS))
follow(join(gstreamer, TLS))
// Their code is in the plugins, which are files of their own.
for (const project of ['gst-plugins-good-1.0', 'gst-libav-1.0', 'gst-plugins-rs', 'glib-networking', 'libvpx']) used.add(project)

if (wrong.size) throw new Error([...wrong].join('\n'))

rmSync(out, { recursive: true, force: true })
let size = 0
for (const [to, from] of files) {
  mkdirSync(dirname(join(out, to)), { recursive: true })
  copyFileSync(from, join(out, to))
  size += statSync(from).size
}
writeFileSync(join(out, 'Licences.txt'), licences().replaceAll(/\r?\n/g, '\r\n'))
writeFileSync(`${out}.nsh`, removal([...files.keys(), 'Licences.txt']))
console.log(`${files.size} files, ${(size / 1e6).toFixed(0)} MB, out of ${used.size} projects`)

/** For the uninstaller: each file, and then the folders if they are empty. */
function removal(names: string[]): string {
  const theirs = (path: string) => `"$INSTDIR\\${path.replaceAll('/', '\\')}"`
  const folders = new Set(names.flatMap(name => name.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))))
  const inside = [...folders].sort((a, b) => b.length - a.length)
  return [...names.map(name => `Delete ${theirs(name)}`), ...inside.map(folder => `RMDir ${theirs(folder)}`), ''].join('\r\n')
}

function licences(): string {
  const rule = `\n${'='.repeat(64)}\n`
  const text = (path: string) => readFileSync(join(root, path), 'utf8')
  const parts = [
    `Contrail\n\n${text('LICENSE')}`,
    `The typefaces Mona Sans and Mona Sans Mono\n\n${text('design/fonts/LICENSE-Mona-Sans.txt')}`,
    `Libraries

Each of these is a file of its own next to the program, as the GStreamer project built it for
its installer, unchanged. Anyone may replace one with another version. The source of each is at
the address below, and how they were built is at
https://gitlab.freedesktop.org/gstreamer/cerbero

${[...used].sort().map(name => `${name}\n  Licence: ${projects[name]!.licence}\n  Source:  ${projects[name]!.source}`).join('\n')}

Microsoft Visual C++ Runtime (${runtime.join(', ')})
  Licence: https://visualstudio.microsoft.com/license-terms/`,
  ]
  const seen = new Map<string, string>()
  for (const name of [...used].sort()) {
    const folder = join(gstreamer!, 'share/licenses', projects[name]!.texts ?? name)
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
  for (const crate of ['contrail-desktop', 'contrail-receiver']) parts.push(`Inside ${crate}\n\n${notices(crate)}`)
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
