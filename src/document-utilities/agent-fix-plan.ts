import { describeFixCapability, planAllAutoFixesV2, planDiagnosticFixV2, selectNonConflictingPlans } from './document-diagnostic-fix-v2'
import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from './diagnostics-types'

// Existing clients that omit a mode keep their original narrow repair scope.
const legacy = new Set(['EXCESSIVE_INTERNAL_BLANK_LINES', 'DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE',
  'DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE', 'DOCUMENT_TERMINAL_NEWLINE_MISSING', 'LIST_EMPTY_ITEM', 'HEADING_REDUNDANT_BOLD'])
const options = { captionAvailable: false }
export type FixChoice = { row: DocumentDiagnostic; intent?: 'explicit'; name?: string }
function describe(code: string) {
  const rule = describeFixCapability(code, false)
  if (rule.actionKind !== 'source-patches' || rule.requiresInput && code !== 'FIGURE_MISSING_NAME') return 'UNAVAILABLE'
  return rule.capability
}

function plan(markdown: string, snapshot: DocumentDiagnosticsSnapshot, code?: string,
  selection?: FixChoice[], allSafe = false) {
  if (!snapshot.documentKey || snapshot.structuralVerified !== true) return { error: 'STALE_DIAGNOSTICS' } as const
  const context = { markdown, snapshotMarkdown: markdown, documentKey: snapshot.documentKey, snapshot,
    locked: false, expectedRevision: snapshot.revision }
  const rows = selection ?? snapshot.diagnostics.filter(d => (!code || d.code === code) &&
    (allSafe ? describe(d.code) === 'AUTO_SAFE' : legacy.has(d.code))).map(row => ({ row })) as FixChoice[]
  // Bound the planner before computing previews. Never silently plan a prefix of a larger batch.
  if (rows.length > 24) return { error: 'LIMIT_EXCEEDED' } as const
  for (const { row, intent, name } of rows) {
    const kind = describe(row.code)
    if (kind === 'UNAVAILABLE' || kind === 'MANUAL_ONLY') return { error: 'CAPABILITY_UNAVAILABLE' } as const
    if ((kind === 'EXPLICIT_ONLY') !== (intent === 'explicit')) return { error: 'INVALID_REQUEST' } as const
    if (kind === 'USER_INPUT_REQUIRED' && !name?.trim()) return { error: 'NEEDS_PARAMETER' } as const
    if (kind !== 'USER_INPUT_REQUIRED' && name !== undefined) return { error: 'INVALID_REQUEST' } as const
  }
  const plans = allSafe && !code ? planAllAutoFixesV2(context, options) : rows.map(({ row, name }) =>
    planDiagnosticFixV2(row, { ...context, input: { name } }, options))
  const { accepted, rejected } = selectNonConflictingPlans(plans)
  if (!accepted.length || selection && rejected.length || accepted.some(p => p.captionName || p.headingOwnership || !p.patches.length)) {
    return { error: 'CAPABILITY_UNAVAILABLE' } as const
  }
  const groups = accepted.map(plan => plan.patches.map(({ start, end, before, after }) => ({ start, end, before, after })))
  return { groups, skipped: rejected.length }
}
export const planAgentFixes = Object.assign(plan, { describe })
