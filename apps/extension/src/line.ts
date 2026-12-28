/** The line between a view and the stage, which may be in another document. */
import type { News, Order } from './shown.ts'
import type { Stage } from './stage.ts'

export interface Line {
  /** Hears everything from now on, and first how things stand. */
  listen(hear: (news: News) => void): void
  tell(order: Order): void
}

/** Whose stage it is. In Firefox there can be two: a film's, and that of the window for sharing. */
export type Holder = 'offscreen' | 'background' | 'share'

/** Lets views in other documents see this stage. `left` is called when one of them has gone. */
export function serve(stage: () => Stage | Promise<Stage>, holder: Holder, left = () => {}): void {
  chrome.runtime.onConnect.addListener(async port => {
    if (port.name !== holder) return
    let isOver = false
    const stops = [() => { isOver = true }]
    port.onDisconnect.addListener(() => {
      stops.forEach(stop => stop())
      left()
    })
    const here = await stage()
    if (isOver) return
    // In this order: the end of watching is news itself, and the port is gone by then.
    stops.push(here.on('news', news => port.postMessage(news)), here.watch())
    port.onMessage.addListener((order: Order) => here.obey(order))
    port.postMessage({ shown: here.shown } satisfies News)
  })
}

/** A line to the stage in some other document, or `null` when nobody there listens. */
export function call(holder: Holder): Promise<Line | null> {
  return new Promise(resolve => {
    const port = chrome.runtime.connect({ name: holder })
    let hear: ((news: News) => void) | null = null
    let first: News | null = null
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError // Read, or Chrome writes a complaint about it.
      resolve(null)
    })
    port.onMessage.addListener((news: News) => {
      if (hear) return hear(news)
      first = news
      resolve({
        listen(next) {
          hear = next
          if (first) hear(first)
        },
        tell: order => port.postMessage(order),
      })
    })
  })
}

/** The same for a stage in this document. */
export const lineTo = (stage: Stage): Line => ({
  listen(hear) {
    stage.watch()
    stage.on('news', hear)
    hear({ shown: stage.shown })
  },
  tell: order => stage.obey(order),
})
