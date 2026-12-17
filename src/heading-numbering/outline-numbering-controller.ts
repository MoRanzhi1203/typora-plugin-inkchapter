import { OutlineLabelController } from './outline-label-controller'
import type { OutlineMatchTraceEntry } from './outline-numbering-adapter'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
import { outlineDiagnosticByElement } from '../document-utilities/document-diagnostic-outline-projection-v514-r2'
// V5.14-R2 §P8 — Left-outline Heading Diagnostic projection (COMMITTED-only).
import {
  OUTLINE_DIAGNOSTIC_PROJECTION_AUDIT_EVENT,
  OUTLINE_DIAGNOSTIC_PROJECTION_V514R2_GATE_KEYS,
  createOutlineDiagnosticProjectionV514R2Counters,
  canonicalHeadingMarkerIdentity,
  evaluateOutlineDiagnosticProjectionV514R2Gates,
  formatOutlineDiagnosticProjectionV514R2GateReport,
  outlineDiagnosticReconciliationToGateCounters,
  projectOutlineDiagnostics,
  reconcileOutlineDiagnosticProjections,
  type OutlineDiagnosticMarkerFact,
  type OutlineDiagnosticProjection,
  type OutlineDiagnosticTargetInput,
  type OutlineHeadingMappingEntry,
} from '../document-utilities/document-diagnostic-outline-projection-v514-r2'

/** The full editor adds diagnostic markers only after the native outline mapping commits. */
export class OutlineNumberingController extends OutlineLabelController {
  // §P8 — the left-outline heading diagnostic projection. The projection only
  // ever exists on a COMMITTED mapping; anything else clears it.
  private countersOutlineDiagnosticV514R2 = createOutlineDiagnosticProjectionV514R2Counters()
  private outlineDiagnosticTargets: OutlineDiagnosticTargetInput[] = []
  private committedOutlineMapping: {
    documentKey: string
    sourceRevision: number
    outlineGeneration: number
    entries: OutlineHeadingMappingEntry[]
    elements: Map<string, HTMLElement>
  } | null = null
  private appliedOutlineDiagnostics = new Map<string, { element: HTMLElement; fact: OutlineDiagnosticMarkerFact }>()
  /** our OWN class writes must never be classified as a native mutation. */
  private isApplyingOutlineDiagnosticProjection = false

  constructor() {
    super()
    this.diagnostics = {
      clear: reset => {
        if (reset) this.outlineDiagnosticTargets = []
        this.committedOutlineMapping = null
        this.clearOutlineDiagnosticProjection()
      },
      applying: () => this.isApplyingOutlineDiagnosticProjection,
      project: () => this.reprojectOutlineDiagnostics(),
      mapping: (trace, items, key, revision, generation) => this.commitDiagnosticMapping(trace, items, key, revision, generation),
      inspect: () => ({
        committedMapping: this.committedOutlineMapping != null,
        targetCount: this.outlineDiagnosticTargets.length,
        appliedCount: this.appliedOutlineDiagnostics.size,
        appliedKeys: [...this.appliedOutlineDiagnostics.keys()],
        gateCounters: { ...this.countersOutlineDiagnosticV514R2 },
        gateDecision: evaluateOutlineDiagnosticProjectionV514R2Gates(this.countersOutlineDiagnosticV514R2).decision,
        gateReport: formatOutlineDiagnosticProjectionV514R2GateReport(this.countersOutlineDiagnosticV514R2),
      }),
    }
  }

  private commitDiagnosticMapping(matchTrace: readonly OutlineMatchTraceEntry[], items: readonly HTMLElement[],
    expectedDocKey: string, expectedRevision: number, outlineGeneration: number) {
    // ── V5.14-R2 §P8 — ONLY a COMMITTED mapping may carry an outline
    // diagnostic projection. The mapping is the ONE heading-identity →
    // outline-item authority (from the matcher's own trace, never re-guessed).
    const entries: OutlineHeadingMappingEntry[] = []
    const elements = new Map<string, HTMLElement>()
    for (const tr of matchTrace) {
      if (tr.decision !== 'MATCH' || tr.selectedNativeIndex == null) continue
      const heading = this.cache.headings[tr.headingIndex]
      const el = items[tr.selectedNativeIndex]
      if (!heading || !el) continue
      const outlineItemIdentity = `outline-item:${tr.selectedNativeIndex}`
      // §P8 — the editor speaks the canonical heading-MARKER identity, so the
      // mapping must too (never the bare canonical key).
      entries.push({
        stableHeadingIdentity: canonicalHeadingMarkerIdentity({ stableIdentity: heading.key, line: null, text: '' }),
        outlineItemIdentity,
      })
      elements.set(outlineItemIdentity, el)
    }
    this.committedOutlineMapping = {
      documentKey: expectedDocKey,
      sourceRevision: expectedRevision,
      outlineGeneration,
      entries,
      elements,
    }
  }

  // ── §P8 — left-outline heading diagnostic projection ───────────────────────

  /**
   * The heading diagnostic occurrences the EDITOR is currently showing. The
   * outline mirrors them — but only onto a COMMITTED mapping (P7).
   */
  setHeadingDiagnosticTargets(targets: readonly OutlineDiagnosticTargetInput[]): void {
    this.outlineDiagnosticTargets = targets
      .filter(t => t.documentKey === this.currentDocumentKey)
      .map(t => ({ ...t }))
    this.reprojectOutlineDiagnostics()
  }

  private outlineDiagnosticClassNames(el: HTMLElement): string[] {
    return Array.from(el.classList).filter(c => c.startsWith('inkchapter-outline-diagnostic'))
  }

  /** Drop every applied outline diagnostic marker (document switch / settle wait). */
  private clearOutlineDiagnosticProjection(): void {
    if (this.appliedOutlineDiagnostics.size === 0) return
    this.isApplyingOutlineDiagnosticProjection = true
    try {
      for (const { element } of this.appliedOutlineDiagnostics.values()) {
        outlineDiagnosticByElement.delete(element)
        for (const c of this.outlineDiagnosticClassNames(element)) element.classList.remove(c)
      }
    } finally {
      this.isApplyingOutlineDiagnosticProjection = false
    }
    this.appliedOutlineDiagnostics.clear()
  }

  /**
   * §P8 — the ONLY projection write. Idempotent by construction: the class set of
   * an item is only mutated when it differs from the DESIRED set, so the
   * projection can never feed the outline observer a change loop.
   */
  private reprojectOutlineDiagnostics(): void {
    const committed = this.committedOutlineMapping
    const authorityOk = committed != null
      && committed.documentKey === this.currentDocumentKey
      && committed.sourceRevision === this.cache.revision
      && committed.outlineGeneration === this.rootGeneration
    const result = projectOutlineDiagnostics({
      documentKey: this.currentDocumentKey,
      sourceRevision: this.cache.revision,
      layoutEpoch: this.nativeMutationEpoch,
      outlineGeneration: this.rootGeneration,
      mappingCommitted: authorityOk,
      targets: this.outlineDiagnosticTargets,
      mapping: authorityOk && committed ? committed.entries : [],
    })

    const severityRankOf: Record<string, number> = { info: 0, warning: 1, error: 2 }
    const desiredByElement = new Map<HTMLElement, Set<string>>()
    const elementByKey = new Map<string, HTMLElement>()
    const severityByElement = new Map<HTMLElement, string>()
    const activeByElement = new Map<HTMLElement, boolean>()
    if (result.state === 'COMMITTED' && committed) {
      for (const p of result.projections) {
        const element = committed.elements.get(p.outlineItemIdentity)
        if (!element || !element.isConnected) continue
        elementByKey.set(p.key, element)
        const prev = severityByElement.get(element)
        if (prev == null || severityRankOf[p.severity] > severityRankOf[prev]) {
          severityByElement.set(element, p.severity)
          outlineDiagnosticByElement.set(element, p)
        }
        if (p.active) activeByElement.set(element, true)
      }
      for (const [element, severity] of severityByElement) {
        const set = new Set<string>(['inkchapter-outline-diagnostic', `inkchapter-outline-diagnostic--${severity}`])
        if (activeByElement.get(element)) set.add('inkchapter-outline-diagnostic--active')
        desiredByElement.set(element, set)
      }
    }

    let textMutation = 0
    this.isApplyingOutlineDiagnosticProjection = true
    try {
      // remove: previously applied but no longer desired / disconnected
      for (const [key, applied] of [...this.appliedOutlineDiagnostics]) {
        if (!desiredByElement.has(applied.element) || !applied.element.isConnected) {
          outlineDiagnosticByElement.delete(applied.element)
          for (const c of this.outlineDiagnosticClassNames(applied.element)) applied.element.classList.remove(c)
          this.appliedOutlineDiagnostics.delete(key)
        }
      }
      // upsert: mutate ONLY when the namespaced class set really differs
      for (const [element, desired] of desiredByElement) {
        const current = this.outlineDiagnosticClassNames(element)
        const same = current.length === desired.size && current.every(c => desired.has(c))
        if (same) continue
        const before = element.textContent ?? ''
        for (const c of current) element.classList.remove(c)
        for (const c of desired) element.classList.add(c)
        if ((element.textContent ?? '') !== before) textMutation++
      }
    } finally {
      this.isApplyingOutlineDiagnosticProjection = false
    }

    // rebuild the applied-map from the DOM truth for the reconciliation
    this.appliedOutlineDiagnostics.clear()
    for (const p of result.projections) {
      const element = elementByKey.get(p.key)
      if (!element) continue
      if (!element.isConnected) continue
      if (!element.classList.contains('inkchapter-outline-diagnostic')) continue
      this.appliedOutlineDiagnostics.set(p.key, { element, fact: this.outlineDiagnosticFactOf(p) })
    }

    const actualFacts = [...this.appliedOutlineDiagnostics.values()].map(a => a.fact)
    const recon = reconcileOutlineDiagnosticProjections(
      result.projections,
      actualFacts,
      this.rootGeneration,
      this.cache.revision,
    )
    const gateCounters = outlineDiagnosticReconciliationToGateCounters(recon, {
      textMutation,
      reasonText: 0,
      badge: 0,
      preSettlePaint: 0,
    })
    for (const key of OUTLINE_DIAGNOSTIC_PROJECTION_V514R2_GATE_KEYS) {
      this.countersOutlineDiagnosticV514R2[key] += gateCounters[key]
    }
    // §P8 — one audit line per projected marker.
    for (const p of result.projections) {
      const applied = this.appliedOutlineDiagnostics.get(p.key)
      emitRuntimeAudit(OUTLINE_DIAGNOSTIC_PROJECTION_AUDIT_EVENT, {
        documentKey: p.documentKey,
        diagnosticId: p.diagnosticId,
        targetIndex: p.targetIndex,
        stableHeadingIdentity: p.stableHeadingIdentity,
        outlineItemIdentity: p.outlineItemIdentity,
        severity: p.severity,
        active: p.active,
        passive: p.passive,
        layoutEpoch: p.layoutEpoch,
        outlineGeneration: p.outlineGeneration,
        sourceRevision: p.sourceRevision,
        markerPresent: !!applied,
        textMutated: false,
        reasonTextPresent: false,
        badgePresent: false,
        decision: applied ? 'PASS' : 'DEFER',
        reason: result.reason,
      })
    }
    emitRuntimeAudit(OUTLINE_DIAGNOSTIC_PROJECTION_AUDIT_EVENT, {
      documentKey: this.currentDocumentKey,
      sourceRevision: this.cache.revision,
      outlineGeneration: this.rootGeneration,
      state: result.state,
      expectedCount: recon.expectedCount,
      actualCount: recon.actualCount,
      missingKeys: recon.missingKeys,
      extraKeys: recon.extraKeys,
      duplicateKeys: recon.duplicateKeys,
      unmappedTargetKeys: result.unmappedTargetKeys,
      gateCounters: { ...this.countersOutlineDiagnosticV514R2 },
      gateReport: formatOutlineDiagnosticProjectionV514R2GateReport(this.countersOutlineDiagnosticV514R2),
      decision: evaluateOutlineDiagnosticProjectionV514R2Gates(this.countersOutlineDiagnosticV514R2).decision,
      reason: result.reason,
    })
  }

  private outlineDiagnosticFactOf(p: OutlineDiagnosticProjection): OutlineDiagnosticMarkerFact {
    return {
      key: p.key,
      documentKey: p.documentKey,
      diagnosticId: p.diagnosticId,
      targetIndex: p.targetIndex,
      stableHeadingIdentity: p.stableHeadingIdentity,
      outlineItemIdentity: p.outlineItemIdentity,
      severity: p.severity,
      active: p.active,
      outlineGeneration: p.outlineGeneration,
      sourceRevision: p.sourceRevision,
    }
  }
}
