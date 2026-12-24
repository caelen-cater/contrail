const $ = id => document.getElementById(id)
const KEY = 'contrail-display-key'
const SCREENS = { sky: 'Sky', board: 'Board', chart: 'Chart' }

let key = localStorage.getItem(KEY) ?? ''
let timer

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
  $('end').hidden = !status.cast.session

  if ($('screens').childElementCount !== homeScreens.length) $('screens').replaceChildren(...homeScreens.map(screenChoice))
  for (const input of $('screens').querySelectorAll('input')) input.checked = !home.url && input.value === home.screen
  if (document.activeElement !== $('page-url')) $('page-url').value = home.url ?? ''
  $('page-form').classList.toggle('active', Boolean(home.url))
  choose($('refresh'), String(home.refreshSec), `every ${home.refreshSec} seconds`)

  for (const input of $('approval').querySelectorAll('input')) input.checked = input.value === policy.approval
  $('rotate').checked = policy.rotateCode
  $('remember').checked = policy.remember
  $('code').textContent = pairing.code ? `${pairing.code.slice(0, -4)} ${pairing.code.slice(-4)}` : 'none'

  $('qr').checked = overlay.qr
  $('during').checked = overlay.duringCast
  choose($('corner'), overlay.corner)
  choose($('size'), overlay.size)
}

function choose(select, value, label = value) {
  if (![...select.options].some(option => option.value === value)) select.append(new Option(label, value))
  select.value = value
}

function screenChoice(id) {
  const label = document.createElement('label')
  label.className = 'screen-choice'
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'screen', value: id })
  input.onchange = () => change('PUT', 'home', { url: null, screen: id })
  const frame = document.createElement('iframe')
  Object.assign(frame, { src: `ui/preview.html?screen=${id}&tools=0`, title: '', tabIndex: -1, loading: 'lazy' })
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
  key = $('key').value.trim()
  $('unlock-error').textContent = ''
  await open()
  if (!$('settings').hidden) localStorage.setItem(KEY, key)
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
$('qr').onchange = event => change('PUT', 'overlay', { qr: event.target.checked })
$('during').onchange = event => change('PUT', 'overlay', { duringCast: event.target.checked })
$('corner').onchange = event => change('PUT', 'overlay', { corner: event.target.value })
$('size').onchange = event => change('PUT', 'overlay', { size: event.target.value })
$('end').onclick = () => change('POST', 'session/end')

if (key) open()
else lock()
