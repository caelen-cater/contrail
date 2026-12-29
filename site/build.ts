// Makes dist/: the landing page and the pages for reading, their stylesheets and scripts, the pictures and the type,
// all with hashed names under /assets/, and the scene of the display's home screen as it is in apps/receiver-linux,
// made smaller.
//
//   bun run build
import { existsSync, readFileSync, statSync } from 'node:fs'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { qrTrailsPath } from '../apps/receiver-linux/ui/lib/qr.js'
import sampleQr from '../apps/receiver-linux/ui/lib/sample-qr.json'
import data from './src/platforms.json'
import flight from './src/flight.json'
import { stars } from './src/stars.ts'
import { highlight, isLanguage } from './src/highlight.ts'
import { PAGES } from './src/pages.ts'
import { escaped, problems, render, renderApps, renderKey, type Platforms } from './src/platforms.ts'
import { hashOf, shared } from './shared.ts'

/** Where the site lives. Only what other sites read needs the whole address: the picture for links, and the sitemap. */
const ORIGIN = 'https://contrail.sh'
const platforms = data as Platforms
const SOURCE = platforms.repository
const root = join(import.meta.dir, '..')

/** The address on GitHub of a file or folder of this repository, and of a heading in it. The build stops at one that is not there. */
function github(path: string): string {
  const [file = '', anchor] = path.split('#')
  const local = join(root, file)
  if (file.includes('..') || !existsSync(local)) throw new Error(`a link leads to ${file}, which is not in the repository`)
  const folder = statSync(local).isDirectory()
  if (anchor !== undefined) {
    // As GitHub names the headings of a document.
    const names = readFileSync(folder ? join(local, 'README.md') : local, 'utf8').split('\n').filter(line => /^#{1,6} /.test(line))
      .map(line => line.replace(/^#+ /, '').trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-'))
    if (!names.includes(anchor)) throw new Error(`a link leads to #${anchor} in ${file}, and no heading there has that name`)
  }
  return `${SOURCE}/${folder ? 'tree' : 'blob'}/main/${file}${anchor === undefined ? '' : `#${anchor}`}`
}

/** Where each link leads. */
const LINKS: Record<string, string> = {
  apps: '/apps',
  own: '/self-host',
  developers: '/developers',
  privacy: '/privacy',
  status: '/status',
  source: SOURCE,
  issues: `${SOURCE}/issues`,
  licence: github('LICENSE'),
}

const here = import.meta.dir
const dist = join(here, 'dist')

await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, 'assets'), { recursive: true })

// Pictures, type, the scene and the first script, which the page that sends has too.
const common = await shared()
for (const [path, body] of common.files) await Bun.write(join(dist, path), body)
const named = common.named
const sceneFolder = common.sceneFolder
// The type for code is GitHub's own file, as it is, so it keeps its name.
{
  const bytes = new Uint8Array(await Bun.file(join(here, '../design/fonts/mona-sans-mono.woff2')).arrayBuffer())
  named.set('mona-sans-mono.woff2', `/assets/mona-sans-mono.${hashOf(bytes)}.woff2`)
  await Bun.write(join(dist, named.get('mona-sans-mono.woff2')!), bytes)
}
const asset = (name: string): string => {
  const path = named.get(name)
  if (!path) throw new Error(`assets/ has no ${name}`)
  return path
}

// The stylesheet, with the tokens it stands on and the pictures under their new names, and the two scripts.
// The stills of the flight are the landing page's own: the page that sends has no use for them.
for (const name of (await readdir(join(here, 'stills'))).sort()) {
  const bytes = new Uint8Array(await Bun.file(join(here, 'stills', name)).arrayBuffer())
  const dot = name.lastIndexOf('.')
  named.set(`flight-${name}`, `/assets/flight-${name.slice(0, dot)}.${hashOf(bytes)}${name.slice(dot)}`)
  await Bun.write(join(dist, named.get(`flight-${name}`)!), bytes)
}
const tokens = await Bun.file(join(here, '../design/tokens.css')).text()
const veil = await Bun.file(join(here, 'src/veil.css')).text()
const sheets: string[] = []
for (const name of ['site.css', 'paper.css', 'land.css']) {
  const styles = (await Bun.file(join(here, 'src', name)).text())
    .replace('@import "../../design/tokens.css";', tokens)
    .replace('@import "./veil.css";', veil)
    .replace(/url\("\.\.\/assets\/([^"]+)"\)/g, (_, picture: string) => `url("${asset(picture)}")`)
    .replace('/*stars-wide*/', stars(false)).replace('/*stars-tall*/', stars(true))
  sheets.push(join(dist, name))
  await Bun.write(join(dist, name), styles)
}
const built = await Bun.build({
  entrypoints: [...sheets, join(here, 'src/land.ts'), join(here, 'src/reading.ts'), join(here, 'src/lost.ts')],
  outdir: dist,
  naming: { entry: 'assets/[name].[hash].[ext]', chunk: 'assets/[name].[hash].[ext]' },
  external: ['/assets/*'],
  minify: true,
  target: 'browser',
})
if (!built.success) throw new AggregateError(built.logs, 'the page did not build')
for (const sheet of sheets) await rm(sheet)
const made = (name: string): string => {
  const output = built.outputs.find(file => file.path.split('/').pop()!.startsWith(`${name}.`))
  if (!output) throw new Error(`nothing was made for ${name}`)
  return `/${output.path.slice(dist.length + 1)}`
}

/** What was made under a name that a stylesheet and a script share. */
const madeAs = (name: string, kind: string): string => {
  const output = built.outputs.find(file => file.path.split('/').pop()!.startsWith(`${name}.`) && file.path.endsWith(kind))
  if (!output) throw new Error(`no ${kind} was made for ${name}`)
  return `/${output.path.slice(dist.length + 1)}`
}

const logo = (await Bun.file(join(here, '../design/icons/contrail-logo.svg')).text())
  .replace(/\s*role="img" aria-label="Contrail"/, ' aria-hidden="true" focusable="false"')
  .replace(/>\s+</g, '><')
  .trim()

const wrong = problems(platforms, folder => existsSync(join(root, folder)), file => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null))
if (wrong.length) throw new Error(`src/platforms.json:\n  ${wrong.join('\n  ')}`)

// The QR code on the display's card, drawn as the display draws it, and the weather beside its clock.
// A file of its own, because pages are sent without compression (see `sent` below) and its path is long.
const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sampleQr.size} ${sampleQr.size}"><path fill="#0c1826" d="${qrTrailsPath(sampleQr)}"/></svg>`
const qr = `/assets/qr.${hashOf(drawing)}.svg`
await Bun.write(join(dist, qr), drawing)
const weather = '<svg class="face-weather" viewBox="0 0 24 24" aria-hidden="true"><path d="M16.32 13.25H7.59A3.42 3.42 0 0 1 7.17 6.44A4.41 4.41 0 0 1 15.73 5.55A3.87 3.87 0 1 1 16.32 13.25ZM5.2 18.4h13.6M8 22h8" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/></svg>'

/** A sample of code as the pages show it. `from` names the files of the repository that every line of it has to stand in, but for the first `free` lines. */
function sample(code: string, language: string, from?: string, free = 0): string {
  if (!isLanguage(language)) throw new Error(`no such language for a sample as ${language}`)
  const text = code.replace(/^\n+|\s+$/g, '')
  if (from !== undefined) {
    const lines = new Set(from.split(' ').flatMap(file => readFileSync(join(root, file), 'utf8').split('\n').map(line => line.trim())))
    for (const line of text.split('\n').slice(free)) if (line.trim() && !lines.has(line.trim())) throw new Error(`a sample has a line that ${from} does not have: ${line}`)
  }
  return `<figure class="code"><pre tabindex="0"><code>${highlight(text, language)}</code></pre></figure>`
}

// The pictures of the flight, without an address yet: the page fetches each when the flight comes near it.
const stills = (flight.stations as { id: string; draft: string }[]).filter(station => station.draft !== 'page')
  .map(station => `<img alt="" data-station="${station.id}" data-wide="${asset(`flight-${station.id}-wide.webp`)}" data-tall="${asset(`flight-${station.id}-tall.webp`)}">`).join('')
// What is being tested, by name, in two calm lines.
const names = (which: 'sends' | 'shows'): string => {
  const list = platforms.platforms.filter(item => item[which] && item.state === 'testing').map(item => escaped(item.name))
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}
const tested = `<ul class="tested"><li><b>Apps that send, in testing:</b> ${names('sends')}.</li><li><b>Displays, in testing:</b> ${names('shows')}.</li><li>None of them is in a store yet. Each is built from source.</li></ul>`

const fill: Record<string, string> = {
  stills, tested,
  css: made('site'), first: common.first, land: madeAs('land', '.css'), landjs: madeAs('land', '.js'),
  paper: made('paper'), reading: made('reading'), lost: made('lost'),
  font: asset('contrail-sans.woff2'),
  key: renderKey(platforms),
  sends: renderApps(platforms, 'sends', lines => sample(lines.join('\n'), 'bash')),
  shows: renderApps(platforms, 'shows', lines => sample(lines.join('\n'), 'bash')),
  scene: `/${sceneFolder}/scene.js`,
  logo, qr, weather, platforms: render(platforms),
  origin: ORIGIN, og: '/contrail-sky.jpg',
  ...LINKS,
}
const filled = (name: string, text: string, more: Record<string, string> = {}): string => text
  .replace(/<pre data-lang="([a-z]+)"(?: data-from="([^"]+)")?(?: data-free="(\d)")?>([\s\S]*?)<\/pre>/g, (_, language: string, from: string | undefined, free: string | undefined, code: string) => sample(code, language, from, Number(free ?? 0)))
  .replace(/\{\{gh:([^}]+)\}\}/g, (_, path: string) => github(path))
  .replace(/\{\{asset:([\w.-]+)\}\}/g, (_, picture: string) => asset(picture))
  .replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = more[key] ?? fill[key]
    if (value === undefined) throw new Error(`${name} asks for {{${key}}}`)
    return value
  })
for (const name of ['index.html', '404.html']) await Bun.write(join(dist, name), filled(name, await Bun.file(join(here, 'src', name)).text()))

// The pages for reading: one frame, and what each has to say.
const frame = await Bun.file(join(here, 'src/pages/frame.html')).text()
for (const page of PAGES) {
  const body = filled(page.slug, await Bun.file(join(here, 'src/pages', `${page.slug}.html`)).text())
  const now = (slug: string): string => (slug === page.slug ? ' aria-current="page"' : '')
  const html = filled(page.slug, frame, {
    slug: page.slug, title: escaped(page.title), description: escaped(page.description), body,
    atApps: now('apps'), atOwn: now('self-host'), atDevelopers: now('developers'), atPrivacy: now('privacy'), atStatus: now('status'),
  })
  // The words that are not for people, on the pages that have not explained them.
  const said = html.replace(/<(script|style|pre)[\s\S]*?<\/\1>|<[^>]+>/g, ' ')
  const not = page.technical ? /chromecast|\u2014/i : /chromecast|\brelay|\bpeer|pairing|\bsession|\u2014/i
  const found = said.match(not)
  if (found) throw new Error(`${page.slug} says "${found[0]}"`)
  await Bun.write(join(dist, `${page.slug}.html`), html)
}
if (existsSync(join(here, 'public'))) await cp(join(here, 'public'), dist, { recursive: true })
// The web sender is served beside this page, and a file that both have has to be the same file.
for (const name of ['icon.svg', 'icon-180.png']) await cp(join(here, '../apps/web/public', name), join(dist, name))
await Bun.write(join(dist, 'robots.txt'), `User-agent: *\nDisallow: /c/\nDisallow: /v1/\n\nSitemap: ${ORIGIN}/sitemap.xml\n`)
await Bun.write(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${ORIGIN}/</loc></url>\n${PAGES.map(page => `  <url><loc>${ORIGIN}/${page.slug}</loc></url>\n`).join('')}</urlset>\n`)

// What a first visit costs, as a server that compresses would send it.
const sent = async (path: string): Promise<[number, number]> => {
  const bytes = new Uint8Array(await Bun.file(join(dist, path)).arrayBuffer())
  // Type and pictures are compressed already.
  // Pages have to arrive as they are (no-transform in relay/core/src/web.ts), and Cloudflare then leaves them uncompressed.
  if (/\.(woff2|webp|html)$/.test(path)) return [bytes.length, bytes.length]
  return [gzipSync(bytes).length, brotliCompressSync(bytes).length]
}
const total = async (paths: string[]): Promise<[number, number]> => {
  let gzip = 0, brotli = 0
  for (const path of paths) { const [g, b] = await sent(path); gzip += g; brotli += b }
  return [gzip, brotli]
}
const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`
const assets = await readdir(join(dist, 'assets'))
const poster = Math.max(...await Promise.all(assets.filter(name => /^sky-(dawn|day|gold|dusk|night)-/.test(name)).map(async name => (await sent(`assets/${name}`))[0])))
const first = await total(['index.html', fill.land!.slice(1), fill.landjs!.slice(1), fill.font!.slice(1)])
const scene = await total(['scene.js', 'almanac.js', 'camera.js', 'noise.js', 'painted.js', 'palette.js', 'ribbons.js', 'shaders.js', 'stage.js', 'traffic.js'].map(name => `${sceneFolder}/${name}`))
console.log(`the first screen: ${kb(first[0])} gzip, ${kb(first[1])} brotli (page, stylesheet, scripts and type: its sky is drawn by the stylesheet)`)
console.log(`the scene:        ${kb(scene[0])} gzip, ${kb(scene[1])} brotli`)
// The box for the code has to be there within a second on a slow phone.
const LIMIT = 150 * 1024
void poster
if (first[0] > LIMIT) throw new Error(`The page weighs ${kb(first[0])} before its pictures, and may weigh ${kb(LIMIT)}.`)
