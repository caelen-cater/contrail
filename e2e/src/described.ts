/** Whether an answer of the display is what spec/openapi/receiver.yaml says, and nothing that it does not say. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './world.ts'

interface Schema {
  $ref?: string
  type?: string | string[]
  enum?: unknown[]
  pattern?: string
  oneOf?: Schema[]
  required?: string[]
  properties?: Record<string, Schema>
  items?: Schema
}

const description = Bun.YAML.parse(readFileSync(join(ROOT, 'spec/openapi/receiver.yaml'), 'utf8')) as { components: { schemas: Record<string, Schema> } }

const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)

/** What is wrong with a value, each with where it is. */
export function complaintsAbout(value: unknown, schema: Schema, at = ''): string[] {
  if (schema.$ref) return complaintsAbout(value, description.components.schemas[schema.$ref.split('/').at(-1)!]!, at)
  if (schema.oneOf) {
    const tries = schema.oneOf.map(one => complaintsAbout(value, one, at))
    return tries.some(complaints => !complaints.length) ? [] : tries[0]!
  }
  const type = typeOf(value)
  const types = [schema.type ?? type].flat()
  const fits = types.includes(type) || (types.includes('integer') && Number.isInteger(value))
  if (!fits) return [`${at} is ${JSON.stringify(value)}, and not ${types.join(' or ')}`]
  if (schema.enum && !schema.enum.includes(value)) return [`${at} is ${JSON.stringify(value)}, which is not listed`]
  if (schema.pattern && typeof value === 'string' && !new RegExp(schema.pattern).test(value)) return [`${at} is ${JSON.stringify(value)}`]
  if (type === 'array' && schema.items) return (value as unknown[]).flatMap((item, index) => complaintsAbout(item, schema.items!, `${at}[${index}]`))
  if (type !== 'object' || !schema.properties) return []
  const object = value as Record<string, unknown>
  const missing = (schema.required ?? []).filter(key => !(key in object)).map(key => `${at}.${key} is missing`)
  const inside = Object.entries(object).flatMap(([key, value]) => {
    const known = schema.properties![key]
    return known ? complaintsAbout(value, known, `${at}.${key}`) : [`${at}.${key} is not described`]
  })
  return [...missing, ...inside]
}

export const complaintsAboutStatus = (status: unknown) => complaintsAbout(status, { $ref: '#/components/schemas/ReceiverStatus' }, 'status')
