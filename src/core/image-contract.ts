import { conforms, object } from './contract-schema'

export const imageTarget = {
  index: { type: 'integer', minimum: 0, maximum: 2047 },
  line: { type: 'integer', minimum: 1, maximum: 524288 },
} as const
export const imageStyleInput = object({ ...imageTarget,
  width: { type: 'string', maxLength: 9 },
  align: { type: 'string', maxLength: 6, enum: ['','left','center','right'] },
  border: { type: 'boolean' },
},['index','line'])
export function validImageStyle(input: unknown) {
  if (!conforms(imageStyleInput,input)) return false
  const { width, align, border } = input as { width?: string; align?: string; border?: boolean }
  if (width === undefined) return align !== undefined || border !== undefined
  return width === '' || (/^\d{1,4}(?:\.\d{1,2})?(?:px|%)$/.test(width) && parseFloat(width) >= 1 &&
    parseFloat(width) <= (width.endsWith('%') ? 100 : 9999))
}
