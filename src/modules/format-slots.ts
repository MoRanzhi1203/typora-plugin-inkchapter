import { CapabilityError } from '../core/capability-registry'
import { record } from '../core/contract-schema'
import { generateStableId, HEADING_LEVELS, DEFAULT_HEADING_LEVEL_POSITION, type HeadingLevelPosition, type ContextualFormatSegment as Segment,
  type HeadingLevel, type HeadingLevelStyle as Style } from '../heading-numbering/heading-types'
import { setSlotSegments } from '../heading-numbering/numbering-engine'
import { isValidTokenStyle } from '../heading-numbering/token-formatter'

const invalid = (): never => { throw new CapabilityError('INVALID_REQUEST') }
export const slotNumber = (n: unknown): n is HeadingLevel => HEADING_LEVELS.some(v => v === n)
const literal = (v: unknown): v is string => typeof v === 'string' && v.length <= 32 &&
  !/[\u0000-\u001f\u007f<>\/\\:\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(v)
function publicParts(style: Style) {
  const parts = style.contextualFormatVariants.withLevelOne
  if (parts.length > 24) return null
  return parts.map(s => {
    if (s.type === 'literal') return literal(s.value) ? { text: s.value } : null
    const { tokenStyle, prefix, suffix } = s.appearance
    return slotNumber(s.level) && isValidTokenStyle(tokenStyle) && literal(prefix) && literal(suffix)
      ? { level: s.level, tokenStyle, prefix, suffix } : null
  })
}
function position(value: unknown): HeadingLevelPosition | null {
  if (!record(value) || Object.keys(value).length !== 4) return null
  const { numberAlignment, numberBoxWidthEm, numberTextGapEm, alignWrappedLines } = value
  const em = (v: unknown, max: number): v is number => typeof v === 'number' && v >= 0 && v <= max && Number.isInteger(v * 10)
  if (numberAlignment !== 'left' && numberAlignment !== 'center' && numberAlignment !== 'right' ||
    !em(numberBoxWidthEm,12) || !em(numberTextGapEm,6) || typeof alignWrappedLines !== 'boolean') return null
  return { numberAlignment, numberBoxWidthEm, numberTextGapEm, alignWrappedLines }
}
export function readSlot(style: Style) {
  return { enabled: style.enabled === true, startAt: Number.isInteger(style.startAt) ? style.startAt : null,
    restartAfterLevel: slotNumber(style.restartAfterLevel) ? style.restartAfterLevel : null,
    position: position(style.position ?? DEFAULT_HEADING_LEVEL_POSITION),
    numberTitleSpacing: style.numberTitleSpacing === 'none' ? 'none' : 'space', segments: publicParts(style) }
}
function segments(value: unknown, slot: HeadingLevel): Segment[] {
  if (!Array.isArray(value) || !value.length || value.length > 24) return invalid()
  const seen = new Set<number>()
  const result = value.map((part): Segment => {
    if (!record(part)) return invalid()
    if (Object.keys(part).length === 1 && literal(part.text) && part.text.length) {
      return { id: generateStableId(), type: 'literal', value: part.text }
    }
    const { level, tokenStyle, prefix, suffix } = part
    if (Object.keys(part).length !== 4 || !slotNumber(level) || level > slot || seen.has(level) || typeof tokenStyle !== 'string' ||
        !isValidTokenStyle(tokenStyle) || !literal(prefix) || !literal(suffix)) return invalid()
    seen.add(level)
    return { id: generateStableId(), type: 'level-reference', level, appearance: { tokenStyle, prefix, suffix } }
  })
  if (!seen.has(slot)) return invalid()
  return result
}
export function editSlot(style: Style, slot: HeadingLevel, patch: unknown): Style {
  if (!record(patch) || !Object.keys(patch).length || Object.keys(patch).some(k =>
    !['enabled','startAt','restartAfterLevel','numberTitleSpacing','position','segments'].includes(k))) return invalid()
  let next = { ...style }
  if ('enabled' in patch) next.enabled = typeof patch.enabled === 'boolean' ? patch.enabled : invalid()
  if ('startAt' in patch) next.startAt = Number.isSafeInteger(patch.startAt) && Number(patch.startAt) > 0 && Number(patch.startAt) <= 999
    ? Number(patch.startAt) : invalid()
  if ('restartAfterLevel' in patch) {
    const v = patch.restartAfterLevel
    next.restartAfterLevel = v === null || slotNumber(v) && v < slot ? v : invalid()
  }
  if ('numberTitleSpacing' in patch) {
    const v = patch.numberTitleSpacing
    next.numberTitleSpacing = v === 'space' || v === 'none' ? v : invalid()
  }
  if ('position' in patch) next.position = position(patch.position) ?? invalid()
  if ('segments' in patch) {
    const updated = setSlotSegments(next,slot,segments(patch.segments,slot))
    // Replaying the same definition must preserve the editor's stable drag targets.
    if (JSON.stringify(publicParts(updated)) !== JSON.stringify(publicParts(style))) next = updated
  }
  return next
}
