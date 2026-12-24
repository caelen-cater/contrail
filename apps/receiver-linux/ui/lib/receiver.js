/** The link to the receiver that serves this page: state comes in, actions go out. */
export function receiver() {
  const key = new URLSearchParams(location.search).get('k') ?? ''
  return {
    subscribe(onState) {
      const events = new EventSource(`events?k=${encodeURIComponent(key)}`)
      events.addEventListener('state', e => onState(JSON.parse(e.data)))
    },
    act(action) {
      return fetch(`action?k=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(action),
      }).catch(() => {})
    },
  }
}
