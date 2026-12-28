/** The line between a view and the stage, which may be in another document. */
import type { News, Order } from './shown.ts'
import type { Stage } from './stage.ts'

export interface Line {
  /** Hears everything from now on, and first how things stand. */
  listen(hear: (news: News) => void): void
  tell(order: Order): void
}

const NAME = 'stage'

/** Lets views in other documents see this stage. `left` is called when one of them has gone. */
export function serve(stage: Stage, left = () => {}): void {
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== NAME) return
    const stops = [stage.watch(), stage.on('news', news => port.postMessage(news))]
    port.onMessage.addListener((order: Order) => stage.obey(order))
    port.onDisconnect.addListener(() => {
      stops.forEach(stop => stop())
      left()
    })
    port.postMessage({ shown: stage.shown } satisfies News)
  })
}

/** A line to the stage in some other document, or `null` when there is none. */
export function call(): Promise<Line | null> {
  return new Promise(resolve => {
    const port = chrome.runtime.connect({ name: NAME })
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
