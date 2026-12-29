const $ = id => document.getElementById(id)
const KEY = 'contrail-display-key'
const SCREENS = { sky: 'Sky', board: 'Board', chart: 'Chart' }
// WMO weather codes, each up to the number in front of it.
const SKIES = [[0, 'clear'], [1, 'mostly clear'], [2, 'partly cloudy'], [3, 'overcast'], [48, 'fog'], [57, 'drizzle'], [67, 'rain'], [77, 'snow'], [82, 'showers'], [86, 'snow showers'], [99, 'thunder']]
/** Why this display is not in the AirPlay list. What stands between ` is something to type or to look up. */
const NO_AIRPLAY = {
  missing: () => 'UxPlay is not installed on this display. On Debian, Ubuntu and Raspberry Pi OS, `sudo apt install uxplay` installs it. Contrail finds it within half a minute.',
  old: version => `This display has UxPlay ${version}, which is too old. Install version 1.68 or later.`,
  unable: () => 'This display cannot take pictures from UxPlay. That needs GStreamer 1.24 or later, with the plugins that Debian and Ubuntu call `gstreamer1.0-plugins-bad`.',
  ended: words => `UxPlay started and ended again, and Contrail keeps trying.${words ? ` The last it said was \`${words.replaceAll('`', '')}\`` : ''}`,
}
const NO_WEATHER = {
  silent: 'The weather service does not answer right now. The display keeps trying.',
  busy: 'The weather service has been asked too often from this network. The display tries again in half an hour.',
  unreadable: 'The weather service gave an answer that makes no sense. The display keeps trying.',
}

let key = localStorage.getItem(KEY) ?? ''
let timer
let search
let searches = 0
let onDisplay = null

async function call(method, path, body) {
  const answer = await fetch(`v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error('This display does not answer. Is it on, and on the same network as you?') })
  const json = await answer.json().catch(() => ({}))
  if (answer.status === 401) {
    lock('That key does not fit this display.')
    throw new Error('')
  }
  if (!answer.ok) throw new Error(json.error?.message ?? 'That did not work. Try again.')
  return json
}

/** Sends a change and shows what the display made of it. */
async function change(method, path, body) {
  $('problem').textContent = ''
  try {
    render(await call(method, path, body))
  } catch (error) {
    await refresh()
    $('problem').textContent = error.message
  }
}

function lock(message = '') {
  clearInterval(timer)
  $('settings').hidden = true
  $('unlock').hidden = false
  $('unlock-error').textContent = message
  $('key').focus()
}

function now({ showing, cast, relay, show }) {
  const by = cast.session?.owner.name
  if (showing === 'show') return `Showing a page until ${new Date(show.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
  if (by) return cast.media?.title ? `${by} is showing “${cast.media.title}”.` : `${by} is sharing a screen.`
  if (relay.host && !relay.online) return `Nothing is being cast. ${relay.host} cannot be reached right now, so codes do not work.`
  return 'Nothing is being cast.'
}

function render(status) {
  const { home, policy, overlay, pairing, homeScreens } = status
  $('unlock').hidden = true
  $('settings').hidden = false
  document.title = `${status.name} settings`
  $('name').textContent = status.name
  $('now').textContent = now(status)
  if (document.activeElement !== $('new-name')) $('new-name').value = status.name
  $('end').hidden = !status.cast.session

  onDisplay = whatIsOn(status)
  if ($('screens').childElementCount !== homeScreens.length) $('screens').replaceChildren(...homeScreens.map(screenChoice))
  tellPictures()
  for (const input of $('screens').querySelectorAll('input')) input.checked = !home.url && input.value === home.screen
  if (document.activeElement !== $('page-url')) $('page-url').value = home.url ?? ''
  $('page-form').classList.toggle('active', Boolean(home.url))
  $('page-problem').hidden = !home.problem
  choose($('refresh'), String(home.refreshSec), `every ${home.refreshSec} seconds`)

  for (const input of $('approval').querySelectorAll('input')) input.checked = input.value === policy.approval
  $('rotate').checked = policy.rotateCode
  $('remember').checked = policy.remember
  showCode(pairing.code)

  renderPlace(status)
  choose($('unit'), status.weather.unit)
  $('unit-hint').hidden = !(status.place && !status.place.country && status.weather.unit === 'auto')
  choose($('clock'), home.clock)

  $('show-name').checked = home.showName
  $('show-name-is').textContent = `“${status.name}”`
  $('show-clock').checked = home.showClock
  $('show-date').checked = home.showDate
  for (const input of $('show-weather').querySelectorAll('input')) input.checked = input.value === home.weather
  $('no-place').hidden = Boolean(status.place)
  for (const input of $('card').querySelectorAll('input')) input.checked = input.value === home.card
  for (const input of $('view').querySelectorAll('input')) input.checked = input.value === home.view

  renderAirPlay(status)

  $('qr').checked = overlay.qr
  $('during').checked = overlay.duringCast
  choose($('corner'), overlay.corner)
  choose($('size'), overlay.size)
}

/** The code as the display sets it: two groups, with the dash of the product between them. */
function showCode(code) {
  const output = $('code')
  output.classList.toggle('none', !code)
  if (!code) return output.replaceChildren('none')
  const dash = Object.assign(document.createElement('span'), { className: 'code-dash' })
  dash.append(document.createElement('i'), document.createElement('b'))
  output.replaceChildren(code.slice(0, -4), dash, code.slice(-4))
  output.setAttribute('aria-label', code.split('').join(' '))
}

function renderAirPlay({ name, airplay }) {
  $('airplay').hidden = !airplay
  if (!airplay) return
  const { enabled, code, state, problem } = airplay
  $('airplay-on').checked = enabled
  $('airplay-who').hidden = !enabled
  $('airplay-code-line').hidden = !enabled || !code
  for (const input of $('airplay-who').querySelectorAll('input')) input.checked = input.value === (code ? 'code' : 'all')
  $('airplay-code').textContent = code
  $('airplay-state').hidden = !enabled
  $('airplay-state').classList.toggle('error', Boolean(problem))
  const words = problem ? NO_AIRPLAY[problem.kind](problem.detail) : {
    starting: 'It is starting.',
    ready: `It is in the list as “${name}”.`,
    casting: 'Somebody is using it right now.',
    waiting: 'It is not in the list while something else is being cast.',
  }[state] ?? ''
  if ($('airplay-state').dataset.words === words) return
  $('airplay-state').dataset.words = words
  $('airplay-state').replaceChildren(...words.split('`').map((part, i) => i % 2 ? Object.assign(document.createElement('code'), { textContent: part }) : part))
}

/** Four digits, which is what Apple's devices ask people for. */
const newAirPlayCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10_000).padStart(4, '0')

async function changeAirPlay(what) {
  await change('PUT', 'airplay', what)
  // Starting takes it a moment.
  setTimeout(refresh, 1000)
}

/** Puts words into `node`, with the numbers somebody can type set as what they are. */
function say(node, words) {
  const parts = words.split(/(-?\d+\.\d+,-?\d+\.\d+)/)
  node.replaceChildren(...parts.map((part, i) => i % 2 ? Object.assign(document.createElement('code'), { textContent: part }) : part))
}

const degrees = number => number.toFixed(2).replace('-', '−')

function countryName(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

function renderPlace({ place, weather }) {
  $('place').hidden = !place
  $('place-label').textContent = place ? 'Change the place' : 'Where is this display?'
  if (!place) return
  const numbers = `${degrees(place.lat)}, ${degrees(place.lon)}`
  $('place-is').textContent = place.name || numbers
  $('place-where').textContent = [place.country && countryName(place.country), place.name && numbers].filter(Boolean).join(' · ')
  const now = weather.now
  const sky = now && SKIES.find(([upTo]) => now.code <= upTo)?.[1]
  $('place-weather').textContent = now
    ? `${String(Math.round(now.temp)).replace('-', '−')} °${now.unit} there now${sky ? `, ${sky}` : ''}.`
    : weather.asks === false ? 'The home screen shows no weather, so nobody is asked for it.'
      : NO_WEATHER[weather.problem] ?? 'Asking for the weather there.'
}

function showPlaces(places, words = '') {
  say($('place-status'), words)
  $('places').replaceChildren(...places.map(place => {
    const numbers = `${degrees(place.lat)}, ${degrees(place.lon)}`
    const button = Object.assign(document.createElement('button'), { type: 'button' })
    const rest = place.name ? [place.region, place.country].filter(Boolean).join(', ') : 'a place without a name'
    button.append(Object.assign(document.createElement('b'), { textContent: place.name || numbers }), ' ', Object.assign(document.createElement('span'), { textContent: rest }))
    button.onclick = async () => {
      $('place-name').value = ''
      showPlaces([])
      await change('PUT', 'place', { name: place.name, lat: place.lat, lon: place.lon, country: place.countryCode })
      // The weather there comes a moment after the place.
      setTimeout(refresh, 1500)
    }
    const item = document.createElement('li')
    item.append(button)
    return item
  }))
}

/** Up to five places with this name. Only the answer to the last question counts. */
async function findPlaces() {
  clearTimeout(search)
  const mine = ++searches
  const name = $('place-name').value.trim()
  if (name.length < 2) return showPlaces([])
  try {
    const { places } = await call('GET', `places?q=${encodeURIComponent(name)}`)
    const words = ['', 'Is it this one?'][places.length] ?? 'Which one is it?'
    if (mine === searches) showPlaces(places, words || `No town called “${name}” was found. Try a larger one nearby, or numbers such as 41.88,-87.63.`)
  } catch (error) {
    if (mine === searches && error.message) showPlaces([], 'Towns cannot be looked up right now. Is this display on the internet? Numbers such as 41.88,-87.63 always work.')
  }
}

function choose(select, value, label = value) {
  if (![...select.options].some(option => option.value === value)) select.append(new Option(label, value))
  select.value = value
}

/**
 * What the small pictures of the screens are told, so that each shows what it would on this display: its name, what
 * its owner chose to see, and the weather if there is any. `query` is for a picture that is not there yet.
 */
function whatIsOn({ name, home, place, weather }) {
  const show = { name: home.showName, clock: home.showClock, date: home.showDate, weather: home.weather, card: home.card, view: home.view }
  const query = new URLSearchParams({ name, show_name: Number(show.name), show_clock: Number(show.clock), show_date: Number(show.date), show_weather: show.weather, card: show.card, view: show.view })
  if (home.clock !== 'auto') query.set('clock', home.clock)
  const state = {
    name, show, clock: home.clock === 'auto' ? {} : { hour12: home.clock === '12' },
    place: place ? { name: place.name, lat: place.lat, lon: place.lon } : null, weather: weather.now ?? null,
  }
  return { query, state, told: JSON.stringify(state) }
}

/** A picture that is still loading has no `preview` yet. It says when it has, and that comes back here. */
function tellPictures() {
  for (const frame of $('screens').querySelectorAll('iframe')) {
    const preview = frame.contentWindow?.preview
    if (!preview || frame.dataset.told === onDisplay.told) continue
    frame.dataset.told = onDisplay.told
    preview.set(onDisplay.state)
  }
}

function screenChoice(id) {
  const label = document.createElement('label')
  label.className = 'screen-choice'
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'screen', value: id })
  input.onchange = () => change('PUT', 'home', { url: null, screen: id })
  const frame = document.createElement('iframe')
  Object.assign(frame, { src: `ui/preview.html?screen=${id}&tools=0&pictures=1&${onDisplay.query}`, title: '', tabIndex: -1, loading: 'lazy' })
  const picture = Object.assign(document.createElement('span'), { className: 'screen-picture' })
  picture.append(frame)
  label.append(input, picture, SCREENS[id] ?? id)
  return label
}

async function renderDevices() {
  const { devices } = await call('GET', 'devices')
  const items = devices.map(device => {
    const item = document.createElement('li')
    const seen = device.connected ? 'connected now' : `last seen ${new Date(device.lastSeenAt).toLocaleDateString()}`
    const words = document.createElement('span')
    words.append(Object.assign(document.createElement('b'), { textContent: device.name }), ` ${seen}`)
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Forget' })
    button.setAttribute('aria-label', `Forget ${device.name}`)
    button.onclick = async () => {
      if (!confirm(`Forget ${device.name}? It will need the code to cast here again.`)) return
      await change('DELETE', `devices/${device.id}`)
      renderDevices()
    }
    item.append(words, button)
    return item
  })
  if (!items.length) items.push(Object.assign(document.createElement('li'), { className: 'none', textContent: 'None yet.' }))
  $('devices').replaceChildren(...items)
}

async function refresh() {
  if (document.hidden) return
  try {
    render(await call('GET', 'status'))
    await renderDevices()
    $('problem').textContent = ''
  } catch (error) {
    $('problem').textContent = error.message
  }
}

function open() {
  clearInterval(timer)
  timer = setInterval(refresh, 5000)
  return refresh()
}

$('unlock').onsubmit = async event => {
  event.preventDefault()
  // However it was copied: the display does not mind small letters, and a browser refuses to send some kinds of dash.
  key = $('key').value.replace(/[^a-z0-9]/gi, '')
  $('unlock-error').textContent = ''
  await open()
  if (!$('settings').hidden) localStorage.setItem(KEY, key)
}
$('name-form').onsubmit = event => {
  event.preventDefault()
  $('new-name').blur()
  change('PUT', 'display', { name: $('new-name').value })
}
$('page-form').onsubmit = event => {
  event.preventDefault()
  change('PUT', 'home', { url: $('page-url').value.trim() || null })
}
$('refresh').onchange = event => change('PUT', 'home', { refreshSec: Number(event.target.value) })
$('approval').onchange = event => change('PUT', 'policy', { approval: event.target.value })
$('rotate').onchange = event => change('PUT', 'policy', { rotateCode: event.target.checked })
$('remember').onchange = event => change('PUT', 'policy', { remember: event.target.checked })
$('new-code').onclick = () => change('POST', 'code/rotate')
$('airplay-on').onchange = event => changeAirPlay({ enabled: event.target.checked })
$('airplay-who').onchange = event => changeAirPlay({ code: event.target.value === 'code' ? newAirPlayCode() : '' })
$('airplay-new-code').onclick = () => changeAirPlay({ code: newAirPlayCode() })
$('qr').onchange = event => change('PUT', 'overlay', { qr: event.target.checked })
$('during').onchange = event => change('PUT', 'overlay', { duringCast: event.target.checked })
$('corner').onchange = event => change('PUT', 'overlay', { corner: event.target.value })
$('size').onchange = event => change('PUT', 'overlay', { size: event.target.value })
$('end').onclick = () => change('POST', 'session/end')
$('place-form').onsubmit = event => {
  event.preventDefault()
  findPlaces()
}
$('place-name').oninput = () => {
  clearTimeout(search)
  search = setTimeout(findPlaces, 400)
}
$('forget-place').onclick = () => change('DELETE', 'place')
$('unit').onchange = event => change('PUT', 'weather', { unit: event.target.value })
$('clock').onchange = event => change('PUT', 'home', { clock: event.target.value })
$('show-name').onchange = event => change('PUT', 'home', { showName: event.target.checked })
$('show-clock').onchange = event => change('PUT', 'home', { showClock: event.target.checked })
$('show-date').onchange = event => change('PUT', 'home', { showDate: event.target.checked })
$('show-weather').onchange = event => change('PUT', 'home', { weather: event.target.value })
$('card').onchange = event => change('PUT', 'home', { card: event.target.value })
$('view').onchange = event => change('PUT', 'home', { view: event.target.value })
$('to-place').onclick = event => {
  event.preventDefault()
  $('place-name').focus()
}
addEventListener('message', event => {
  if (event.origin === location.origin && event.data === 'contrail-preview' && onDisplay) tellPictures()
})

if (key) open()
else lock()
