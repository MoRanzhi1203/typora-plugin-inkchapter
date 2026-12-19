import { planDiagnosticFixV2, selectNonConflictingPlans } from './document-diagnostic-fix-v2'
import type { DocumentDiagnosticsSnapshot } from './diagnostics-types'

// Only auto-safe, independent source repairs. Never grant numbering ownership,
// change an object, or invoke a fixer that requires additional user input.
const eligible = new Set(['EXCESSIVE_INTERNAL_BLANK_LINES', 'DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE',
  'DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE', 'DOCUMENT_TERMINAL_NEWLINE_MISSING', 'LIST_EMPTY_ITEM', 'HEADING_REDUNDANT_BOLD'])
export function planAgentFixes(markdown: string, snapshot: DocumentDiagnosticsSnapshot, code?: string) {
  if (!snapshot.documentKey || snapshot.structuralVerified !== true) return []
  const context = { markdown, snapshotMarkdown: markdown, documentKey: snapshot.documentKey, snapshot,
    locked: false, expectedRevision: snapshot.revision }
  const plans = snapshot.diagnostics.filter(d => eligible.has(d.code) && (!code || code === d.code)).slice(0, 24)
    .map(d => planDiagnosticFixV2(d, context, { captionAvailable: false }))
    .filter(p => p.capability === 'AUTO_SAFE' && !p.captionName && !p.headingOwnership && p.patches.length)
  return selectNonConflictingPlans(plans).accepted.map(plan => plan.patches.map(({ start, end, before, after }) =>
    ({ start, end, before, after })))
}
