const MODIFIERS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'])

/** A pressed combination as people write it. `null` while only Ctrl, Alt or Shift are down. */
export function combination(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string | null {
  if (MODIFIERS.has(event.key)) return null
  // The key itself, not what Shift or Alt make of it.
  const key = /^(?:Key|Digit)(.)$/.exec(event.code)?.[1] ?? /^(?:F\d+|Escape|Space|Home|End|Insert|Delete|PageUp|PageDown|Pause)$/.exec(event.code)?.[0]
  if (!key) return null
  const held = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super'].filter(Boolean)
  // A plain letter would be taken from every other program.
  if (!held.some(name => name !== 'Shift') && !/^F\d+$/.test(key)) return null
  return [...held, key].join('+')
}
