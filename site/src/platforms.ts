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
  /** What it can do. */
  does?: string
  /** A download, a store address or a page of ours, once there is one. */
  get: string | null
  /** What the link to `get` says. */
  getName?: string
  /** How to get it today, from source. */
  how?: How
  /** The place on /apps that says the same at length. */
  guide?: string
}

export interface How {
  needs: string
  /** The files of the repository that the commands are taken from. */
  from: string[]
  run: string[]
  then: string | null
}

export interface Platforms {
  repository: string
  states: Record<State, string>
  platforms: Platform[]
}

export interface Group { title: string; items: Platform[] }

const ORDER: readonly State[] = ['today', 'testing', 'building']
const MEANS: Record<State, string> = {
  today: 'It has been run for real, on the thing itself.',
  testing: 'It has run in tests, emulators or simulators only.',
  building: 'It is not ready to try.',
}
/** Words that are ours, or that the people who read this page have no use for. */
const NOT_SAID = /chromecast|\brelay|\bpeer|pairing|\bsession|\u2014/i

/** Everything that is wrong with the file. Empty when it can be shown. `exists` says whether a folder is in the repository. */
export function problems(data: Platforms, exists: (folder: string) => boolean, read?: (file: string) => string | null): string[] {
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
    if (NOT_SAID.test(`${item.name} ${item.note} ${item.does ?? ''} ${item.how?.needs ?? ''} ${item.how?.then ?? ''}`)) say('uses a word this page does not use')
    if (item.does !== undefined && !item.does.trim().endsWith('.')) say('needs a "does" that is a sentence')
    if (item.how) {
      if (!item.how.needs?.trim().endsWith('.')) say('needs a sentence about what building it needs')
      if (!item.how.run?.length) say('has a "how" without commands')
      // A command on the site that its own folder does not give would be an invented one.
      const known = read ? (item.how.from ?? []).map(read) : []
      if (known.some(text => text === null)) say(`takes its commands from a file that is not there: ${item.how.from.join(', ')}`)
      const lines = new Set(known.flatMap(text => (text ?? '').split('\n').map(line => line.trim())))
      if (read) for (const command of item.how.run ?? []) if (!lines.has(command.trim())) say(`has a command that ${item.how.from.join(' and ')} does not have: ${command}`)
    }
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

/** Where an entry is told about on this site. */
export const place = (item: Platform): string => (item.builds ? '/developers' : `/apps#${item.id}`)

/** A small drawing for each list: the thing one sends from, the display with the three streaks of the mark, and a page of one's own. */
const DRAWN: Record<string, string> = {
  'Send from': '<path d="M6.5 7.5h19v12.5h-19zM3 24h26"/><path d="M12 15.8l8-3.3M17 11.9l3 .6-1.3 2.7"/>',
  'Show on': '<path d="M4 6.5h24v15h-24zM12 26h8M16 21.5v4.5"/><path d="M10 17.6l11-4.2M9 15l8-3M11.5 19.3l7-2.7"/>',
  'Build with': '<path d="M12 9.5l-6.5 6.5 6.5 6.5M20 9.5l6.5 6.5-6.5 6.5M17.8 7l-3.6 18"/>',
}

/**
 * The board on the landing page: three lists of names. How far each is, is said once above the board and by one
 * mark: lit for what works today. The words of the state are there for whoever does not see the mark. What it does
 * and how to build it stand at its place on /apps.
 */
export function render(data: Platforms): string {
  const row = (item: Platform): string => {
    const name = item.code ? `<code>${escaped(item.name)}</code>` : escaped(item.name)
    return `              <li data-state="${item.state}"><a class="name" href="${place(item)}">${name}</a><span class="state">${escaped(data.states[item.state])}</span></li>`
  }
  return groups(data).map(group => [
    '          <div class="where">',
    `            <h3><svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">${DRAWN[group.title] ?? ''}</svg>${escaped(group.title)}</h3>`,
    '            <ul>',
    ...group.items.map(row),
    '            </ul>',
    '          </div>',
  ].join('\n')).join('\n')
}

/** Under the board: what its marks mean, for the states that are on it. */
export const renderMarks = (data: Platforms): string => ORDER
  .filter(state => data.platforms.some(item => item.state === state))
  .map(state => `<span data-state="${state}">${escaped(data.states[state])}</span>`)
  .join('')

/** What the lights on /apps mean, for those that are lit there. */
export const renderKey = (data: Platforms): string => ORDER
  .filter(state => data.platforms.some(item => !item.builds && item.state === state))
  .map(state => `    <li><span class="light" data-state="${state}"></span><b>${escaped(data.states[state])}</b><span>${MEANS[state]}</span></li>`)
  .join('\n')

/** One list of /apps: each entry with its state, what it does, and how to get it today. */
export function renderApps(data: Platforms, key: 'sends' | 'shows', code: (lines: string[]) => string): string {
  const group = groups(data).find(found => found.items.some(item => item[key]))
  const entry = (item: Platform): string => {
    const source = `${data.repository}/tree/main/${item.folder}`
    const links: string[] = []
    if (item.get) links.push(`<a href="${escaped(item.get)}"${item.get.startsWith('/') ? '' : ' rel="noopener"'}>${escaped(item.getName ?? 'Get it')}</a>`)
    if (item.guide) links.push(`<a href="#${item.guide}">How to set one up</a>`)
    links.push(`<a href="${escaped(source)}" rel="noopener">Source</a>`)
    const how = item.how
      ? [
          '      <details>',
          '        <summary>Build it from source</summary>',
          `        <p>You need: ${escaped(item.how.needs)}</p>`,
          code(item.how.run),
          ...(item.how.then ? [`        <p>${escaped(item.how.then)}</p>`] : []),
          '      </details>',
        ]
      : []
    return [
      `    <li id="${item.id}" data-state="${item.state}">`,
      `      <h3>${escaped(item.name)}</h3>`,
      `      <p class="state">${escaped(data.states[item.state])}</p>`,
      '      <div class="about">',
      ...(item.does ? [`      <p>${escaped(item.does)}</p>`] : []),
      `      <p class="far">${escaped(item.note)}</p>`,
      '      <div class="get">',
      ...how,
      `      <p class="links">${links.join('')}</p>`,
      '      </div>',
      '      </div>',
      '    </li>',
    ].join('\n')
  }
  return ['  <ul class="apps">', ...(group?.items ?? []).map(entry), '  </ul>'].join('\n')
}
