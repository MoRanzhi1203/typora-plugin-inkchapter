import type { HeadingLevel } from './heading-types'

export type NumberingStart = 'h1' | 'h2'
export function resolveHeadingStructure(settings: { numberingStart?: NumberingStart }) {
  const numberingStart = settings.numberingStart ?? 'h2'
  const level = numberingStart === 'h1' ? 1 : 2
  return { numberingStart, includesH1: level === 1,
    numberingRootPhysicalLevel: level, defaultEditablePhysicalLevel: level } as const
}

export type ResolvedHeadingStructure = ReturnType<typeof resolveHeadingStructure>

export interface HeadingGap {
  reason: 'MISSING_PARENT' | 'INVALID_ANCESTOR'
  validThrough: number
}

/** One bounded ancestry stack per traversal. A nonzero counter, a configured
 * start value or a previous sibling cannot stand in for an actual parent. */
export function headingAncestry(start: NumberingStart) {
  const root = resolveHeadingStructure({ numberingStart: start }).numberingRootPhysicalLevel
  const stack: Array<HeadingGap | null> = []
  return (level: number): HeadingGap | undefined => {
    while (stack.length >= level) stack.pop()
    const parent = stack[level - 2]
    let gap: HeadingGap | undefined
    if (level > root && parent !== null) {
      let validThrough = root - 1
      while (stack[validThrough] === null) validThrough++
      gap = { reason: parent ? 'INVALID_ANCESTOR' : 'MISSING_PARENT', validThrough }
    }
    stack[level - 1] = gap ?? null
    return gap
  }
}

/** Style slot index: 1-5 are shared, 6 is available only with H1 numbering. */
export type StyleSlot = 1 | 2 | 3 | 4 | 5 | 6

/**
 * Resolve which style slot a physical heading maps to.
 *
 * h2: H1→null, H2→1, H3→2, H4→3, H5→4, H6→5
 * h1:  H1→1, H2→2, H3→3, H4→4, H5→5, H6→6
 */
export function resolveStyleSlot(
  start: NumberingStart,
  physicalLevel: HeadingLevel,
): StyleSlot | null {
  if (start === 'h2') {
    if (physicalLevel === 1) return null
    return (physicalLevel - 1) as StyleSlot
  }
  return physicalLevel as StyleSlot
}

/**
 * Reverse mapping: given a style slot index, return the physical heading level
 * that the slot maps to in the given start.
 *
 * h2: S1→H2, S2→H3, S3→H4, S4→H5, S5→H6
 * h1:  S1→H1, S2→H2, ..., S6→H6
 * Returns null for S6 when numbering starts at H2.
 */
export function resolvePhysicalHeadingForStyleSlot(
  start: NumberingStart,
  slot: StyleSlot,
): HeadingLevel | null {
  if (start === 'h2') {
    if (slot === 6) return null // S6 unused for H2
    return (slot + 1) as HeadingLevel
  }
  return slot as HeadingLevel
}