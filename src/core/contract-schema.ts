/** Closed JSON data only. The same contract validates SDK, local and remote calls. */
export type Field =
  | { type: 'string'; maxLength: number; minLength?: number; enum?: readonly string[] }
  | { type: 'integer' | 'number'; minimum: number; maximum: number }
  | { type: 'boolean' }
  | { type: 'array'; items: Field; minItems?: number; maxItems: number }
  | Shape
export interface Shape {
  type: 'object'
  properties: Readonly<Record<string, Field>>
  required: readonly string[]
  additionalProperties: false
}
export function object(properties: Shape['properties'] = {}, required = Object.keys(properties)): Shape {
  return { type: 'object', properties, required, additionalProperties: false }
}
export function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}
const forbidden = new Set(['__proto__','prototype','constructor'])
export function conforms(field: Field, value: unknown, depth = 0): boolean {
  if (depth > 10) return false
  switch (field.type) {
    case 'string': return typeof value === 'string' && value.length >= (field.minLength ?? 0) && value.length <= field.maxLength &&
      (!field.enum || field.enum.includes(value)) && !/[\uD800-\uDFFF]/u.test(value)
    case 'boolean': return typeof value === 'boolean'
    case 'integer': case 'number': return typeof value === 'number' && Number.isFinite(value) &&
      (field.type === 'number' || Number.isSafeInteger(value)) && value >= field.minimum && value <= field.maximum
    case 'array': return Array.isArray(value) && value.length >= (field.minItems ?? 0) && value.length <= field.maxItems &&
      value.every(item => conforms(field.items, item, depth + 1))
    case 'object': return record(value) && field.additionalProperties === false && field.required.every(k => Object.hasOwn(value,k)) &&
      Object.keys(value).every(k => !forbidden.has(k) && Object.hasOwn(field.properties,k) && conforms(field.properties[k],value[k],depth + 1))
    default: return false
  }
}
