// The sky as finished pictures, for a computer that cannot draw it, and for the first moment on one that can. The
// pictures come with the program (../stills, made by sky/tools). All pictures of one weather show the same clouds from the
// same place, with the sun at different heights: laid over each other by their share they are one sky, whose light changes
// with the hours. A new mixture is made on the minute, when the digits of the clock change, and nothing runs in between.
import STILLS from '../stills/list.js'

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v))
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const mix = (a, b, t) => a + (b - a) * t

/** What stands in for a weather that has no pictures of its own. */
const INSTEAD = { thunder: 'rain', rain: 'overcast', snow: 'overcast', fog: 'overcast', overcast: 'fair', clear: 'fair' }
/** Degrees the sun goes round before and after its highest and its lowest place, in which morning turns into afternoon. */
const TURN = 7

/** Which pictures make the sky of a moment, and by which share: [[still, share], …]. `tall`: for a display that stands upright. */
export function mixtureOf({ view, weather, height, past, tall = false }, stills = STILLS) {
  const shaped = stills.filter(still => (still.shape === 'tall') === tall)
  if (shaped.length) stills = shaped
  let kind = weather
  while (!stills.some(still => still.view === view && still.weather === kind) && INSTEAD[kind]) kind = INSTEAD[kind]
  let all = stills.filter(still => still.view === view && still.weather === kind)
  if (!all.length) all = stills.filter(still => still.view === view)
  if (!all.length) return []
  // `past` is 0 at noon, negative before it and 180 at midnight.
  const night = ((past % 360) + 360) % 360, setting = Math.abs(past) < 90 ? smooth(-TURN, TURN, past) : 1 - smooth(180 - TURN, 180 + TURN, night)
  const shares = new Map()
  for (const [side, share] of [['rising', 1 - setting], ['setting', setting]]) {
    if (share <= 0) continue
    // A picture that says no side is good for both: noon, and the night.
    const row = all.filter(still => !still.side || still.side === side).sort((a, b) => a.height - b.height)
    if (!row.length) continue
    let i = row.findIndex(still => still.height > height)
    if (i < 0) i = row.length
    const under = row[Math.max(0, i - 1)], over = row[Math.min(row.length - 1, i)], t = under === over ? 0 : smooth(0.33, 0.67, (height - under.height) / (over.height - under.height))
    for (const [still, part] of [[under, 1 - t], [over, t]]) if (part * share > 0.004) shares.set(still, (shares.get(still) ?? 0) + part * share)
  }
  const sum = [...shares.values()].reduce((a, b) => a + b, 0)
  return [...shares].map(([still, share]) => [still, share / sum])
}

/** What the face has to know of a mixture: each still knows it of itself, from when it was made. */
export function lookOf(mixture) {
  const blend = pick => mixture.reduce((sum, [still, share]) => sum + pick(still.look) * share, 0), colour = key => [0, 1, 2].map(i => blend(look => look[key][i]))
  const corner = name => Object.fromEntries(['min', 'max', 'mean'].map(what => [what, blend(look => look.corners[name][what])]))
  return { light: blend(look => look.light), ground: colour('ground'), top: colour('top'), corners: { name: corner('name'), left: corner('left'), right: corner('right') } }
}

/** @param box what the pictures are laid into */
export function makePictures(box) {
  const layers = [0, 1].map(() => {
    const canvas = document.createElement('canvas')
    canvas.className = 'sky-scene-picture'
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;visibility:hidden'
    box.append(canvas)
    return canvas
  })
  const glasses = document.createElement('div')
  glasses.style.cssText = 'position:absolute;inset:0;visibility:hidden'
  box.append(glasses)
  const loaded = new Map()
  let front = 0, shown = '', kind = '', turn = 0, mixture = [], panes = []

  const load = still => {
    if (!loaded.has(still)) {
      const image = new Image()
      image.src = new URL(`../stills/${still.file}`, import.meta.url).href
      loaded.set(still, image.decode().then(() => image))
      loaded.get(still).catch(() => loaded.delete(still))
    }
    return loaded.get(still)
  }

  function paint(canvas, images) {
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2), W = box.clientWidth * ratio, H = box.clientHeight * ratio, k = Math.min(1, 1920 / Math.max(W, H))
    const w = Math.max(2, Math.round(W * k)), h = Math.max(2, Math.round(H * k))
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const pen = canvas.getContext('2d', { alpha: false })
    pen.globalCompositeOperation = 'copy'
    for (const [image, share] of images) {
      // The foot of the picture is kept, and across an upright display the place where the low sun stands.
      const by = Math.max(w / image.naturalWidth, h / image.naturalHeight), iw = image.naturalWidth * by, ih = image.naturalHeight * by
      pen.globalAlpha = share
      pen.drawImage(image, clamp(w / 2 - iw * mix(0.42, 0.5, smooth(0.8, 1.6, w / h)), w - iw, 0), h - ih, iw, ih)
      pen.globalCompositeOperation = 'lighter'
    }
    pen.globalAlpha = 1
  }

  /** Smoked glass is a blur, and here it has to be made only when the picture changes. */
  function frost() {
    glasses.replaceChildren()
    const canvas = layers[front]
    if (!canvas.width || !mixture.length) return
    const k = canvas.width / box.clientWidth, vmin = Math.min(box.clientWidth, box.clientHeight) / 100
    for (const pane of panes) {
      const small = 6, w = Math.max(8, Math.round(pane.width / small)), h = Math.max(8, Math.round(pane.height / small)), far = 3.4 * vmin / small, more = Math.ceil(far * 2)
      const copy = Object.assign(document.createElement('canvas'), { width: w + 2 * more, height: h + 2 * more }), pen = copy.getContext('2d', { willReadFrequently: true })
      pen.imageSmoothingQuality = 'high'
      pen.drawImage(canvas, (pane.x - more * small) * k, (pane.y - more * small) * k, copy.width * small * k, copy.height * small * k, 0, 0, copy.width, copy.height)
      const picture = pen.getImageData(0, 0, copy.width, copy.height)
      blur(picture, far); pen.putImageData(picture, 0, 0)
      const glass = document.createElement('div')
      glass.style.cssText = `position:absolute;overflow:hidden;left:${pane.x}px;top:${pane.y}px;width:${pane.width}px;height:${pane.height}px;border-radius:${pane.radius}px;opacity:${pane.opacity}`
      copy.style.cssText = `position:absolute;left:${-more * pane.width / w}px;top:${-more * pane.height / h}px;width:${copy.width * pane.width / w}px;height:${copy.height * pane.height / h}px`
      glass.append(copy); glasses.append(glass)
    }
  }

  return {
    /**
     * Shows the sky of a moment.
     * @param moment { view, weather, height, past }: where from, which weather, the sun's height and how far it is past noon, in degrees
     * @param softly milliseconds in which another picture comes in, and `steps`, how many frames that is given
     * @returns whether there is a picture on the display now
     */
    async show(moment, { softly = 0, steps = 0 } = {}) {
      const next = mixtureOf({ ...moment, tall: box.clientHeight > box.clientWidth }), key = JSON.stringify([next.map(([still, share]) => [still.file, Math.round(share * 60)]), box.clientWidth, box.clientHeight])
      if (!next.length || !box.clientWidth) return false
      if (key === shown) return true
      const mine = ++turn, images = await Promise.all(next.map(async ([still, share]) => [await load(still), share])).catch(() => null)
      if (mine !== turn) return Boolean(shown)
      if (!images) return false
      for (const still of loaded.keys()) if (!next.some(([wanted]) => wanted === still)) loaded.delete(still)
      // The same sky a minute later takes the place of the one before. Another weather or another view comes in slowly.
      const now = `${moment.view} ${moment.weather}`, fade = kind && now !== kind && softly > 0
      if (!fade) paint(layers[front], images)
      else {
        const back = layers[1 - front]
        paint(back, images)
        layers[front].style.zIndex = 0
        Object.assign(back.style, { zIndex: 1, visibility: 'visible' })
        const coming = back.animate([{ opacity: 0 }, { opacity: 1 }], { duration: softly, easing: steps ? `steps(${steps}, end)` : 'linear' }), last = layers[front]
        front = 1 - front
        coming.finished.then(() => { if (layers[front] === back) last.style.visibility = 'hidden' }, () => {})
      }
      shown = key; kind = now; mixture = next
      layers[front].style.visibility = glasses.style.visibility = 'visible'
      glasses.style.zIndex = 2
      frost()
      return true
    },
    look: () => (mixture.length ? lookOf(mixture) : null),
    frost(next) { panes = next.filter(pane => pane.opacity > 0); if (shown) frost() },
    /** Takes them away again and gives their memory back. */
    clear() {
      turn++; shown = kind = ''; mixture = []; loaded.clear(); glasses.replaceChildren()
      for (const canvas of layers) { canvas.style.visibility = 'hidden'; canvas.width = canvas.height = 1 }
    },
  }
}

/** A bell over the picture, `far` pixels wide, along the lines and then along the columns. */
function blur({ data, width, height }, far) {
  const reach = Math.ceil(far * 2), bell = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * far * far))), all = bell.reduce((a, b) => a + b, 0), from = new Float32Array(data.length)
  for (const [step, line, long, count] of [[4, width * 4, width, height], [width * 4, 4, height, width]]) {
    from.set(data)
    for (let row = 0; row < count; row++) for (let i = 0; i < long; i++) for (let c = 0; c < 3; c++) {
      let sum = 0
      for (let j = -reach; j <= reach; j++) sum += from[row * line + clamp(i + j, 0, long - 1) * step + c] * bell[j + reach]
      data[row * line + i * step + c] = sum / all
    }
  }
}
