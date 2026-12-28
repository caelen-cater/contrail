// What exists and how far it is, read from platforms.json and turned into the lists the pages show.

export type State = 'today' | 'testing' | 'building'

export interface Platform {
  id: string
  name: string
  /** The name is something one types, and is set as that. */
  code?: boolean
  sends?: boolean
  shows?: boolean
  builds?: boolean
  state: State
  /** One honest sentence. */
  note: string
  /** Its place in the repository. */
  folder: string
  /** A download, a store address or a page of ours, once there is one. */
  get: string | null
}

export interface Platforms {
  repository: string
  states: Record<State, string>
  platforms: Platform[]
}

export interface Group { title: string; items: Platform[] }

const ORDER: readonly State[] = ['today', 'testing', 'building']
/** Words that are ours, or that the people who read this page have no use for. */
const NOT_SAID = /chromecast|\brelay|\bpeer|pairing|\bsession|\u2014/i

/** Everything that is wrong with the file. Empty when it can be shown. `exists` says whether a folder is in the repository. */
export function problems(data: Platforms, exists: (folder: string) => boolean): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const item of data.platforms) {
    const say = (what: string): void => { found.push(`${item.id || item.name}: ${what}`) }
    if (!/^[a-z][a-z0-9-]*$/.test(item.id ?? '')) say('needs an id in small letters')
    if (seen.has(item.id)) say('is there twice')
    seen.add(item.id)
    if (!item.name?.trim()) say('has no name')
    if (!(item.state in data.states)) say(`has no such state as "${item.state}"`)
    if ([item.sends, item.shows, item.builds].filter(Boolean).length !== 1) say('stands in exactly one list: sends, shows or builds')
    if (!item.note?.trim().endsWith('.')) say('needs a note that is a sentence')
    if (NOT_SAID.test(`${item.name} ${item.note}`)) say('uses a word this page does not use')
    if (!item.folder || item.folder.startsWith('/') || item.folder.includes('..') || !exists(item.folder)) say(`names a folder that is not there: ${item.folder}`)
    if (item.get !== null && !/^(https:\/\/|\/)/.test(item.get)) say('has a "get" that is no address')
  }
  return found
}

/** The three lists, each with what works first. Within a state the file's own order stays. */
export function groups(data: Platforms): Group[] {
  const pick = (title: string, key: 'sends' | 'shows' | 'builds'): Group => ({
    title,
    items: data.platforms.filter(item => item[key]).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)),
  })
  return [pick('Send from', 'sends'), pick('Show on', 'shows'), pick('Build with', 'builds')].filter(group => group.items.length > 0)
}

export const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Where an entry leads: to what one can get, and until there is such a thing, to its source. */
export const address = (data: Platforms, item: Platform): string => item.get ?? `${data.repository}/tree/main/${item.folder}`

export function render(data: Platforms): string {
  const row = (item: Platform): string => {
    const name = item.code ? `<code>${escaped(item.name)}</code>` : escaped(item.name)
    const outside = item.get?.startsWith('/') ? '' : ' rel="noopener"'
    return [
      `            <li data-state="${item.state}">`,
      `              <a class="name" href="${escaped(address(data, item))}"${outside}>${name}</a>`,
      `              <span class="note">${escaped(item.note)}</span>`,
      `              <span class="state">${escaped(data.states[item.state])}</span>`,
      '            </li>',
    ].join('\n')
  }
  return groups(data).map(group => [
    '        <div class="where">',
    `          <h3>${escaped(group.title)}</h3>`,
    '          <ul>',
    ...group.items.map(row),
    '          </ul>',
    '        </div>',
  ].join('\n')).join('\n')
}
