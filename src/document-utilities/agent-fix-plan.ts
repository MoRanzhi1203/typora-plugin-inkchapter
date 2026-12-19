import { describeFixCapability, orderedAutoFixes, planAllAutoFixesV2, planDiagnosticFixV2, selectNonConflictingPlans } from './document-diagnostic-fix-v2'
import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from './diagnostics-types'

// Existing clients that omit a mode keep their original narrow repair scope.
const legacy = new Set(['EXCESSIVE_INTERNAL_BLANK_LINES', 'DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE',
  'DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE', 'DOCUMENT_TERMINAL_NEWLINE_MISSING', 'LIST_EMPTY_ITEM', 'HEADING_REDUNDANT_BOLD'])
const options = { captionAvailable: false }
export type FixChoice = { row: DocumentDiagnostic; intent?: 'explicit'; name?: string; language?: string }
function describe(code: string) {
  const rule = describeFixCapability(code, false)
  if (rule.actionKind !== 'source-patches' || rule.requiresInput && code !== 'FIGURE_MISSING_NAME' && code !== 'CODE_MISSING_LANGUAGE') return 'UNAVAILABLE'
  return rule.capability
}

function plan(markdown: string, snapshot: DocumentDiagnosticsSnapshot, code?: string,
  selection?: FixChoice[], allSafe = false, batch = false) {
  if (!snapshot.documentKey || snapshot.structuralVerified !== true) return { error: 'STALE_DIAGNOSTICS' } as const
  const context = { markdown, snapshotMarkdown: markdown, documentKey: snapshot.documentKey, snapshot,
    locked: false, expectedRevision: snapshot.revision }
  if (batch && (selection || !allSafe)) return { error:'INVALID_REQUEST' } as const
  const ordered = batch ? orderedAutoFixes(snapshot.diagnostics,false).filter(row => !code || row.code === code) : undefined
  const rows:FixChoice[] = ordered ? ordered.slice(0,24).map(row => ({ row })) : selection ?? snapshot.diagnostics.filter(d => (!code || d.code === code) &&
    (allSafe ? describe(d.code) === 'AUTO_SAFE' : legacy.has(d.code))).map(row => ({ row })) as FixChoice[]
  // Bound the planner before computing previews. Never silently plan a prefix of a larger batch.
  if (rows.length > 24) return { error: 'LIMIT_EXCEEDED' } as const
  const languageOnly = rows.some(({ row }) => row.code === 'CODE_MISSING_LANGUAGE')
  if (languageOnly && rows.some(({ row }) => row.code !== 'CODE_MISSING_LANGUAGE')) return { error: 'INVALID_REQUEST' } as const
  for (const { row, intent, name, language } of rows) {
    const kind = describe(row.code)
    if (kind === 'UNAVAILABLE' || kind === 'MANUAL_ONLY') return { error: 'CAPABILITY_UNAVAILABLE' } as const
    if ((kind === 'EXPLICIT_ONLY') !== (intent === 'explicit')) return { error: 'INVALID_REQUEST' } as const
    if (languageOnly) {
      if (name !== undefined) return { error:'INVALID_REQUEST' } as const
      if (!language) return { error:'NEEDS_PARAMETER' } as const
      if (!/^[A-Za-z0-9_+#.-]{1,32}$/.test(language)) return { error:'INVALID_REQUEST' } as const
      if (!Number.isSafeInteger(row.metadata?.renderedFenceCount)) return { error:'STALE_DIAGNOSTICS' } as const
      continue
    }
    if (language !== undefined) return { error:'INVALID_REQUEST' } as const
    if (kind === 'USER_INPUT_REQUIRED' && !name?.trim()) return { error: 'NEEDS_PARAMETER' } as const
    if (kind !== 'USER_INPUT_REQUIRED' && name !== undefined) return { error: 'INVALID_REQUEST' } as const
  }
  const plans = allSafe && !code && !batch ? planAllAutoFixesV2(context, options) : rows.map(({ row, name, language }) =>
    planDiagnosticFixV2(row, { ...context, input: { name, language } }, options))
  const { accepted, rejected } = selectNonConflictingPlans(plans)
  if (!accepted.length || selection && rejected.length || accepted.some(p => p.captionName || p.headingOwnership || !p.patches.length)) {
    return { error: 'CAPABILITY_UNAVAILABLE' } as const
  }
  const groups = accepted.map(plan => plan.patches.map(({ start, end, before, after }) => ({ start, end, before, after })))
  if (languageOnly && accepted.some(p => p.patches.length !== 1 || p.patches[0].kind !== 'insert-language')) {
    return { error:'PROTECTED_SOURCE' } as const
  }
  let deferred = 0
  if (ordered) {
    let count = 0, size = 2
    for (const [i,group] of groups.entries()) {
      const bytes = new TextEncoder().encode(JSON.stringify(group)).length - 2 + (count ? 1 : 0)
      if (count + group.length > 24 || size + bytes > 12000) {
        if (!i) return { error:'LIMIT_EXCEEDED' } as const
        groups.length = i
        break
      }
      count += group.length; size += bytes
    }
    deferred = ordered.length - rejected.length - groups.length
  }
  return { groups, skipped: rejected.length, languageOnly, deferred }
}
/** Use the panel's canonical target resolver. A missing-name diagnostic never grants
 * a general rename, deletion or permission to edit a different object. */
function captionTarget(markdown:string, snapshot:DocumentDiagnosticsSnapshot, row:DocumentDiagnostic, name:string) {
  if (!snapshot.documentKey || !snapshot.structuralVerified || !snapshot.diagnostics.includes(row) || !name.trim()) return
  const repair = planDiagnosticFixV2(row,{ markdown,snapshotMarkdown:markdown,documentKey:snapshot.documentKey,
    snapshot,locked:false,expectedRevision:snapshot.revision,input:{ name } },{ captionAvailable:true })
  if (!repair.ok || !repair.captionName || repair.patches.length) return
  const { targetKind:kind,targetIdentity } = repair.captionName
  const ordinal = Number(targetIdentity.split(':')[2])
  if (!Number.isSafeInteger(ordinal) || ordinal < 0 || targetIdentity !== 'block:' + kind + ':' + ordinal) return
  if (row.location && 'stableIdentity' in row.location && row.location.stableIdentity && row.location.stableIdentity !== targetIdentity) return
  if (row.targetIdentity && row.targetIdentity !== targetIdentity) return
  return { kind,ordinal }
}
export const planAgentFixes = Object.assign(plan, { describe, captionTarget })
