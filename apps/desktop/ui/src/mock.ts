/** Every state of the window, made up, to look at in a browser: `?show=mirror`. Not in what people get. */
import type { Bridge, Failure, Playing, Reason, Receiving, Settings, View } from './bridge.ts'

const KITCHEN = { id: 'mfrggzdfmztwq2lknnwg', name: 'Kitchen TV', known: true, nearby: true }
const HOME: View = {
  scene: 'home', site: 'contrail.sh', me: 'Sam’s laptop', codeLength: 6, checkingCode: false, codeFailure: null, several: [],
  displays: [KITCHEN, { id: 'b', name: 'Meeting room', known: true, nearby: false }, { id: 'c', name: 'Lobby', known: false, nearby: true, half: 'Q4' }],
  display: null, code: null, found: false, askedUntil: null, checkingNumber: false, numberWrong: false, modes: [], playing: null, connected: true,
  wish: null, showing: null, replace: null, choices: [], chooser: 'system', failure: null, note: null,
}
const NOTHING: Playing = {
  state: 'idle', mode: null, ours: false, owner: null, title: null, mime: null, duration: null, position: 0, at: Date.now(), live: false, seekable: false,
  level: 70, muted: false, hidden: null,
}
const FILM: Playing = { ...NOTHING, state: 'playing', mode: 'url', ours: true, owner: 'Sam’s laptop', title: 'Harbour at dawn', mime: 'video/mp4', duration: 754_000, position: 251_000, seekable: true }
const READY: View = { ...HOME, scene: 'ready', display: KITCHEN, found: true, modes: ['url', 'mirror', 'file'], playing: NOTHING }
const OFF: Receiving = { state: 'off', missing: false, failed: false, code: null, site: null, showing: null, by: null }

const scenes: Record<string, Partial<View>> = {
  home: {},
  first: { displays: [] },
  waiting: { wish: { source: 'file', name: 'Harbour.mp4' } },
  wrong: { displays: [], codeFailure: { reason: 'code_unknown', site: 'contrail.sh' } },
  several: { scene: 'several', several: [KITCHEN, { id: 'x', name: null, known: false, nearby: false }] },
  finding: { ...READY, found: false, code: 'K7 4M9X', display: { ...KITCHEN, name: null }, modes: [], playing: null },
  ready: READY,
  choosing: { ...READY, scene: 'choosing', wish: { source: 'screen', name: null } },
  picking: { ...READY, scene: 'picking', wish: { source: 'window', name: null }, choices: [
    { id: 1, name: 'Budget 2027.ods', surface: 'window', width: 1440, height: 900 },
    { id: 2, name: 'Holiday pictures', surface: 'window', width: 1100, height: 760 },
    { id: 3, name: 'A window with a name that is far too long to fit on one line of this list', surface: 'window', width: 800, height: 600 }] },
  approve: { ...READY, scene: 'approve', askedUntil: Date.now() + 42_000, wish: { source: 'screen', name: null } },
  number: { ...READY, scene: 'number', askedUntil: Date.now() + 42_000, wish: { source: 'screen', name: null } },
  replace: { ...READY, scene: 'replace', replace: 'Ana’s phone', wish: { source: 'screen', name: null }, playing: { ...FILM, ours: false, owner: 'Ana’s phone' } },
  sending: { ...READY, scene: 'sending', wish: { source: 'screen', name: null } },
  mirror: { ...READY, scene: 'mirror', showing: { source: 'screen', name: null, sound: true, held: false }, playing: { ...FILM, mode: 'mirror', title: null, duration: null } },
  window: { ...READY, scene: 'mirror', showing: { source: 'window', name: 'Holiday pictures', sound: false, held: false }, playing: { ...FILM, mode: 'mirror', title: null, duration: null } },
  held: { ...READY, scene: 'mirror', showing: { source: 'window', name: null, sound: false, held: true }, playing: { ...FILM, mode: 'mirror', title: null, duration: null } },
  remote: { ...READY, scene: 'remote', playing: FILM, showing: { source: 'file', name: 'Harbour.mp4', sound: false, held: false } },
  theirs: { ...READY, scene: 'remote', playing: { ...FILM, ours: false, owner: 'Ana’s phone' } },
  trouble: { ...READY, scene: 'trouble' },
}

/** A picture for a shared window: something with an edge, so that its fit can be seen. */
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="440"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#12507f"/><stop offset="1" stop-color="#eaf1f5"/></linearGradient></defs><path fill="url(#g)" d="M0 0h640v440H0z"/><path d="M0 360l170-130 120 90 90-60 260 180H0z" fill="#0c1826" opacity=".75"/></svg>')}`

export function mockBridge(query: URLSearchParams): Bridge {
  const show = query.get('show') ?? 'home'
  const reason = query.get('failure') as Reason | null
  const failure: Failure | null = reason && { reason, ...(query.has('mode') && { mode: query.get('mode') as 'url' }) }
  let view: View = { ...HOME, ...scenes[show], ...(failure && { ...READY, scene: 'trouble', failure }) }
  let settings: Settings = { name: 'Sam’s laptop', relay: 'contrail.sh', sound: true, hotkey: 'Ctrl+Alt+S', autostart: false }
  let receiving: Receiving = query.has('receiving') ? { ...OFF, state: 'on', code: 'K74M9X', site: 'contrail.sh', showing: 'home' } : OFF
  let tell = (_: View) => {}
  let tellReceiving = (_: Receiving) => {}
  const go = (scene: string) => tell((view = { ...HOME, ...scenes[scene] }))
  return {
    version: __APP_VERSION__,
    ask(ask) {
      console.info('ask', ask)
      if (ask.do === 'home') go('home')
      else if (ask.do === 'display' || ask.do === 'code' || ask.do === 'stop' || ask.do === 'else') go('ready')
      else if (ask.do === 'share') go(ask.surface === 'window' ? 'picking' : 'mirror')
      else if (ask.do === 'pick') go('window')
      else if (ask.do === 'play' || ask.do === 'file') go('remote')
      else if (ask.do === 'cancel') go('ready')
    },
    onView: next => { tell = next; next(view) },
    onReceiving: next => { tellReceiving = next; next(receiving) },
    onPicture: next => next(['window', 'held'].includes(show) ? PICTURE : null),
    receive: on => tellReceiving((receiving = on ? { ...OFF, state: 'on', code: 'K74M9X', site: 'contrail.sh', showing: 'home' } : OFF)),
    openDisplaySettings: () => {},
    settings: () => Promise.resolve(settings),
    surroundings: () => Promise.resolve({ tray: !query.has('bare'), keysFromDesktop: query.has('bare') }),
    changeSettings: change => Promise.resolve(change.relay?.includes('/')
      ? { settings, wrong: { relay: 'That is not the name of a site. It looks like contrail.example.org.' } }
      : { settings: (settings = { ...settings, ...change }), wrong: {} }),
  }
}
