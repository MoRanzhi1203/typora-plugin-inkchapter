import type { NumberedHeading, HeadingNumberingSettings, HeadingLevel } from './heading-types'

/**
 * The TOP visible level renders as `1.` (strict: physical H2, loose: H1).
 * Deeper levels keep `1.1`, `1.1.1`, so the dot terminates the first-level
 * number only. This is a DISPLAY rule (body + outline); semantic labels and
 * source persistence keep the pure number value.
 */
export function resolveTopVisibleLevel(settings: HeadingNumberingSettings): HeadingLevel {
  const loose = settings.headingStructureMode === 'loose'
    || (settings.headingStructureMode == null && settings.showLevelOneNumber === true)
  return loose ? 1 : 2
}

/**
 * Format numbering result into display labels.
 * Labels are computed by the engine; the formatter extracts them and applies
 * the top-level display terminator.
 */
export function formatNumberedHeadings(
  headings: NumberedHeading[],
  settings: HeadingNumberingSettings,
): string[] {
  const topLevel = resolveTopVisibleLevel(settings)
  return headings.map((h) => {
    if (h.label !== '' && h.level === topLevel && /^[0-9]+$/.test(h.label)) {
      return `${h.label}.`
    }
    return h.label
  })
}

/** Extract label gaps from NumberedHeading results for DOM attribution. */
export function extractLabelGaps(headings: NumberedHeading[]): string[] {
  return headings.map((h) => h.labelGap)
}

export interface NumberingFormatter {
  format(headings: NumberedHeading[], settings: HeadingNumberingSettings): string[]
}

export const decimalHierarchicalFormatter: NumberingFormatter = {
  format: formatNumberedHeadings,
}
