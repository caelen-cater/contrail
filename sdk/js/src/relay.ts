import { ContrailError } from './error.ts'

/**
 * A relay as somebody has written it, without the slash that every address copied from a browser ends in. One that is
 * no address is a mistake in the page, and nothing that a visitor could mend.
 */
export function readRelay(text: string): string {
  const relay = text.trim().replace(/\/$/, '')
  if (/^(https?:\/\/)?(\[[\da-f:.]+\]|[\w-]+(\.[\w-]+)*)(:\d{1,5})?$/i.test(relay)) return relay
  throw new ContrailError('unexpected', { relay: text, message: `"${text}" is not a relay. Name its host, such as contrail.sh, or its address, such as https://contrail.sh` })
}
