// The landing page: the code, the flight down, and the pieces of the product that explain it on the ground.
import { startCode } from './code-field.ts'
import { startFlight } from './flight.ts'
import { startGround } from './ground.ts'
import { showKnown } from './known.ts'

const calm = matchMedia('(prefers-reduced-motion: reduce)')
const root = document.documentElement

startCode(calm)
startCode(calm, '#code-again')
showKnown()
// The first script gave the page the colour of this hour's sky for a phone's bars. This page begins above the sky.
document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#04070d')
void document.fonts?.ready.then(() => {
  try { localStorage.setItem('contrail.type', '1') } catch { /* a browser that keeps nothing */ }
})

const ground = startGround(calm)
let flight: ReturnType<typeof startFlight> = null
let asked = false

function fly(): void {
  const on = !calm.matches
  root.classList.toggle('flown', on)
  if (on && !flight) flight = startFlight()
  measure()
}
function measure(): void {
  ground.measure()
  if (root.classList.contains('flown')) flight?.measure()
  paint()
}
function paint(): void {
  asked = false
  const y = Math.max(0, scrollY)
  if (root.classList.contains('flown')) flight?.paint(y)
  ground.paint(y)
}

fly()
addEventListener('scroll', () => { if (!asked) { asked = true; requestAnimationFrame(paint) } }, { passive: true })
addEventListener('resize', measure)
addEventListener('load', measure)
void document.fonts?.ready.then(measure)
calm.addEventListener?.('change', fly)
root.classList.add('ready')
