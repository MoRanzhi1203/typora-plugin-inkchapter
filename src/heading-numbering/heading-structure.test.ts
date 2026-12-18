import { describe, it, expect } from 'vitest'
import {
  resolveHeadingStructure,
  resolveStyleSlot,
  resolvePhysicalHeadingForStyleSlot,
} from './heading-structure'
import type {
  NumberingStart,
  ResolvedHeadingStructure,
  StyleSlot,
} from './heading-structure'
import type { HeadingDescriptor, HeadingLevel } from './heading-types'

it('uses H2 unless H1 numbering is selected', () => {
  expect(resolveHeadingStructure({}).numberingRootPhysicalLevel).toBe(2)
  expect(resolveHeadingStructure({ numberingStart: 'h1' }).numberingRootPhysicalLevel).toBe(1)
})

it.each(['h1', 'h2'] as const)('starts editing at the selected %s root without mutating preferences', numberingStart => {
  const input = Object.freeze({ numberingStart })
  const level = numberingStart === 'h1' ? 1 : 2
  expect(resolveHeadingStructure(input)).toEqual({
    numberingStart, includesH1: level === 1, numberingRootPhysicalLevel: level, defaultEditablePhysicalLevel: level,
  })
})

describe('resolveStyleSlot', () => {
  it('strict H1 → null (title)', () => {
    expect(resolveStyleSlot('h2', 1)).toBeNull()
  })
  it('strict H2 → S1', () => {
    expect(resolveStyleSlot('h2', 2)).toBe(1)
  })
  it('strict H3 → S2', () => {
    expect(resolveStyleSlot('h2', 3)).toBe(2)
  })
  it('strict H6 → S5', () => {
    expect(resolveStyleSlot('h2', 6)).toBe(5)
  })
  it('loose H1 → S1', () => {
    expect(resolveStyleSlot('h1', 1)).toBe(1)
  })
  it('loose H6 → S6', () => {
    expect(resolveStyleSlot('h1', 6)).toBe(6)
  })
})

describe('resolvePhysicalHeadingForStyleSlot', () => {
  it('strict S1 → H2', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h2', 1)).toBe(2)
  })
  it('strict S2 → H3', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h2', 2)).toBe(3)
  })
  it('strict S5 → H6', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h2', 5)).toBe(6)
  })
  it('strict S6 → null (not used)', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h2', 6)).toBeNull()
  })
  it('loose S1 → H1', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h1', 1)).toBe(1)
  })
  it('loose S6 → H6', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h1', 6)).toBe(6)
  })
})

describe('slot mapping round-trip', () => {
  it('strict H→slot→H identity', () => {
    for (const lv of [2, 3, 4, 5, 6] as HeadingLevel[]) {
      const slot = resolveStyleSlot('h2', lv)
      expect(slot).not.toBeNull()
      const back = resolvePhysicalHeadingForStyleSlot('h2', slot!)
      expect(back).toBe(lv)
    }
  })
  it('loose H→slot→H identity', () => {
    for (const lv of [1, 2, 3, 4, 5, 6] as HeadingLevel[]) {
      const slot = resolveStyleSlot('h1', lv)
      expect(slot).not.toBeNull()
      const back = resolvePhysicalHeadingForStyleSlot('h1', slot!)
      expect(back).toBe(lv)
    }
  })
})
